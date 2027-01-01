import { execFile } from "node:child_process";
import { basename } from "node:path";
import { SessionUpdate } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { canStopPartway, effectOfCommand } from "./effects.ts";
import type { StoppedCommand } from "./instructions.ts";
import { withoutShell } from "./permission-question.ts";

/** One thing that the sandbox of macOS stopped, as the system recorded it. */
export interface Denial {
  program: string;
  operation: string;
  /** A file or an address. Empty for some operations. */
  target: string;
}

/** Everything that the sandbox stopped on this computer between two times, in milliseconds. Empty when nobody can tell. */
export type FindDenials = (from: number, to: number) => Promise<Denial[]>;

const query = `processID == 0 AND senderImagePath ENDSWITH "/Sandbox" AND eventMessage CONTAINS " deny("`;
/** Programs look for many services and settings that they can do without. Only these make a command fail. */
const decisive = /^(?:file-write|file-read|network|process-exec|forbidden-exec|signal)/;

/** Reads the records of the system, which takes about a second. The output of a command could say anything. */
export const readDenials: FindDenials = (from, to) => new Promise((resolve) => {
  const at = (time: number) => `@${Math.floor(time / 1000)}`;
  const args = ["show", "--start", at(from), "--end", at(to + 1999), "--style", "ndjson", "--predicate", query];
  execFile("/usr/bin/log", args, { timeout: 10_000, maxBuffer: 32 * 1024 * 1024 }, (error, output) => resolve(error ? [] : parseDenials(output)));
});

export function parseDenials(output: string): Denial[] {
  return output.split("\n").flatMap((line) => {
    try {
      const { eventMessage } = JSON.parse(line) as { eventMessage?: unknown };
      // Claude Code adds a second line of its own.
      const [, program, operation, target = ""] = /^Sandbox: (.+?)\(\d+\) deny\(\d+\) (\S+)(?: ([^\n]*))?/.exec(String(eventMessage)) ?? [];
      return program && operation && decisive.test(operation) && !target.startsWith("/dev/") ? [{ program, operation, target }] : [];
    } catch {
      return [];
    }
  });
}

/** Only says which failures are worth a look at the records. They decide. */
const hints = /not permitted|permission denied|denied by sandbox|read-only file system|EPERM|EACCES|EROFS|ENOTFOUND|EAI_AGAIN|resolve host|name resolution|unreachable|couldn't connect|connection (?:refused|failed)|failed to connect/i;
const shells = ["sh", "bash", "zsh"];
/** A package manager or a script runs as one of these. */
const interpreters = /^(?:node|deno|bun|python|ruby|perl|java)/i;
/** The system cuts the name of a program. */
const longestName = 16;

const programsIn = (command: string) => command.split(/[\s;&|()<>'"`]+/).map((word) => basename(word).slice(0, longestName)).filter((word) => /^[a-z]/i.test(word));
const names = (text: string, { target }: Denial) => target.startsWith("/") && basename(target).length > 1 && text.includes(basename(target));

/** Whether a record is about this command. Other programs in a sandbox run at the same time. */
export function isAbout(command: string, denial: Denial) {
  const { program, operation, target } = denial;
  if (names(command, denial)) return true;
  // Each of them writes files of its own, such as a history, and goes on without them.
  if (shells.includes(program)) return target === "";
  if (programsIn(command).some((name) => name === program || program.startsWith(`${name}-`))) return true;
  return interpreters.test(program) && operation.startsWith("network");
}

interface Call {
  command: string;
  startedAt: number;
  endedAt?: number;
  status?: string;
  output: string;
}

/** More of them in one turn have the same cause. */
const mostLooks = 5;
const longestWindow = 3 * 60_000;
/** Codex only tells about a short command when it is over. */
const lateStart = 2000;
const longestOutput = 16_384;

const looksStopped = ({ status, output }: Call) => status === "failed" && hints.test(output);

/**
 * Finds the commands of an agent that its sandbox stopped, and that the person heard nothing about. The adapters do not say why a
 * command failed: one shows only its output, the other guesses from the words in it. Without `find` nobody can tell.
 */
export class SandboxBlocks {
  readonly #find: FindDenials | undefined;
  readonly #calls = new Map<string, Call>();
  /** What the agent asked about in this run, whatever the answer was. */
  readonly #asked: string[] = [];
  readonly #told = new Set<string>();
  /** Commands of earlier turns that can have stopped after their first steps. */
  readonly #partial = new Set<string>();
  readonly #heldBack = new Set<string>();
  #held: string[] = [];

  constructor(find?: FindDenials) {
    this.#find = find;
  }

  asked(what: string) {
    this.#asked.push(what);
    // The agent found its way without being told.
    this.#held = [];
  }

  /**
   * Whether this request would run all of a command again that already stopped partway. An agent does that in spite of its
   * instructions, and the person cannot see which steps are done. It happens once for each request, because the agent can be right.
   */
  holdsBack(what: string) {
    this.#keepPartial(this.#calls.values());
    if (this.#heldBack.has(what) || ![...this.#partial].some((command) => what.includes(command))) return false;
    this.#heldBack.add(what);
    this.#held.push(what);
    return true;
  }

  #keepPartial(calls: Iterable<Call>) {
    for (const call of calls) if (looksStopped(call) && canStopPartway(call.command)) this.#partial.add(call.command);
  }

  /** What was held back in this turn, unless the agent has asked for something else since then. */
  takeHeld() {
    const held = this.#held;
    this.#held = [];
    return held;
  }

  watch(update: SessionUpdate) {
    if (SessionUpdate.isToolCallUpdate(update)) {
      const { toolCallId: id, rawInput, status } = update;
      let call = this.#calls.get(id);
      if (!call && rawInput && typeof rawInput === "object" && "command" in rawInput && typeof rawInput.command === "string") {
        call = { command: withoutShell(rawInput.command), startedAt: Date.now(), output: "" };
        this.#calls.set(id, call);
      }
      if (!call || !status) return;
      call.status = status;
      if (status === "failed" || status === "completed") call.endedAt ??= Date.now();
    } else if (SessionUpdate.isTerminalUpdate(update) || SessionUpdate.isTerminalOutputChunk(update)) {
      const call = this.#calls.get(update.terminalId);
      const data = SessionUpdate.isTerminalUpdate(update) ? update.output?.data : update.data;
      if (!call || !data) return;
      const text = Buffer.from(data, "base64").toString();
      call.output = (SessionUpdate.isTerminalUpdate(update) ? text : call.output + text).slice(-longestOutput);
    }
  }

  /** Each command comes once. Nothing comes for one that the person was asked about or that worked later. */
  async take(): Promise<StoppedCommand[]> {
    const calls = [...this.#calls.values()];
    this.#calls.clear();
    this.#keepPartial(calls);
    if (!this.#find) return [];
    const open = calls.filter((call, index) => looksStopped(call) && !this.#told.has(call.command) && !this.#asked.includes(call.command)
      && !calls.slice(index + 1).some((later) => later.command === call.command && later.status === "completed"));
    const blocks = new Map<string, StoppedCommand>();
    for (const { command, startedAt, endedAt = Date.now() } of open.slice(-mostLooks)) {
      const found = await this.#find(Math.max(startedAt - lateStart, endedAt - longestWindow), endedAt);
      const denials = found.filter((denial) => isAbout(command, denial));
      if (denials.length === 0 || denials.every((denial) => this.#isKnown(command, denial))) continue;
      this.#told.add(command);
      blocks.set(command, { command, onlyReads: effectOfCommand(command) === "none" });
    }
    return [...blocks.values()];
  }

  /** The agent can have asked for the rest of a command, or for the same thing in another way. */
  #isKnown(command: string, denial: Denial) {
    const isNamed = names(command, denial);
    return this.#asked.some((asked) => (isNamed ? names(asked, denial) : programsIn(command).some((program) => programsIn(asked).includes(program))));
  }
}
