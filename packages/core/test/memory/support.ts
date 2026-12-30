import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentCatalog, AgentQuota, CoreCommand, PassageComment, RunUsage, WorkspaceEvent } from "@octave/contracts";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { AgentMessage, AgentRun } from "../../src/agent.ts";
import { Core } from "../../src/core.ts";
import type { DiagnosticDetails } from "../../src/diagnostics.ts";
import { runIdFor } from "../../src/ids.ts";
import type { MemoryOptions } from "../../src/memory/capture/capture.ts";
import type { MemoryEdit, MemoryItem } from "../../src/memory/contract.ts";
import type { SteerableMessage } from "../../src/steering.ts";
import { databasePath } from "../support/database.ts";

const backend = (id: string) => ({ id, name: id, kind: "live" as const, availability: { status: "available" as const }, models: [], thinkingLevels: [], defaults: { modelId: null, thinkingId: null } });
const catalog: AgentCatalog = { backends: [backend("claude-code"), backend("codex")] };
type Unnumbered<Message> = Message extends { sequence: number } ? Omit<Message, "sequence"> : Message;

export const usage = (totalTokens: number): RunUsage => ({ inputTokens: totalTokens, cachedTokens: 0, outputTokens: 0, totalTokens, costUsd: null, models: null, leftOut: null });

/** One connection, played by the test. */
export class Connection {
  readonly source = "live" as const;
  readonly run: AgentRun;
  readonly sent = new Map<string, string>();
  readonly pending = new Set<string>();
  isClosed = false;
  stops = 0;
  #sequence = 0;
  readonly #onMessage: (message: SteerableMessage) => void;

  constructor(run: AgentRun, onMessage: (message: SteerableMessage) => void) {
    this.run = run;
    this.#onMessage = onMessage;
  }

  get pendingSteers() { return [...this.pending]; }
  tell(message: Unnumbered<SteerableMessage>) {
    this.#onMessage((message.type === "disconnected" ? message : { ...message, sequence: ++this.#sequence }) as SteerableMessage);
  }
  say(text = "Understood.") { this.tell({ type: "text", text }); }
  complete() { this.tell({ type: "completed" }); }
  settle(submissionId: string, verdict: "steer-read" | "steer-returned" | "steer-uncertain", startsRun = false) {
    this.pending.delete(submissionId);
    this.tell(verdict === "steer-read" ? { type: verdict, submissionId, startsRun } : { type: verdict, submissionId });
  }
  steer(id: string, text: string) {
    this.sent.set(id, text);
    this.pending.add(id);
  }
  report(...items: unknown[]) { return this.run.tool!.call({ items }); }
  answer() {}
  cancel() { this.stops += 1; }
  close() {
    this.isClosed = true;
    for (const id of this.pendingSteers) this.settle(id, "steer-uncertain");
  }
}

/** The references in a prompt, as an agent finds them. */
export const refsIn = (text: string) => [...(/<octave-reference>([\s\S]*?)<\/octave-reference>/.exec(text)?.[1] ?? "").matchAll(/m-[0-9a-f]{10}(?:\.\d+)?/g)].map(([ref]) => ref);

export const claim = (message: string, quote: string, more: Record<string, unknown> = {}) => ({ message, quote, kind: "decision", status: "settled", topic: "Navigation", statement: quote, ...more });

export let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-memory-"));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(folder, { recursive: true });
});

const project = (id: string, name: string) => ({ id, name, color: "#000", agentOverride: null });
const discussion = (id: string, homeProjectId: string, title: string) => ({ id, title, homeProjectId, linkedProjectIds: [], closedAt: null, agent: null, isTitleProvisional: false });

/** Two discussions of Octave, one of OES, one of Reginald and one of a project that has nothing to do with them. */
export const scenario = {
  projects: [project("octave", "Octave"), project("oes", "OES"), project("reginald", "Reginald"), project("garden", "Garden")],
  discussions: [discussion("sidebar", "octave", "Private sidebar talk"), discussion("redesign", "octave", "Redesign"), discussion("rail", "oes", "Rail"), discussion("api", "reginald", "API"), discussion("roses", "garden", "Roses")],
  script: () => [],
};

/** The files as they are now, as if Octave had been killed. The next start uses them. */
export function crash() {
  const copy = mkdtempSync(join(tmpdir(), "octave-memory-"));
  cpSync(folder, copy, { recursive: true });
  return () => {
    rmSync(folder, { recursive: true });
    cpSync(copy, folder, { recursive: true });
    rmSync(copy, { recursive: true });
  };
}

export function start({ memory = {}, offersTool = true, isOffered = true, hasFolder = false }: { memory?: MemoryOptions; offersTool?: boolean; isOffered?: boolean; /** Its discussions have a workspace, as in the desktop app. */ hasFolder?: boolean } = {}) {
  const connections: Connection[] = [];
  const isolated: Connection[] = [];
  const events: WorkspaceEvent[] = [];
  const records: ({ name: string } & DiagnosticDetails)[] = [];
  const open = (list: Connection[]) => (run: AgentRun, onMessage: (message: SteerableMessage) => void) => {
    const connection = new Connection(run, onMessage);
    list.push(connection);
    if (isOffered) run.tool?.onOffered();
    return connection;
  };
  const core = Core.start({
    databasePath: databasePath(folder),
    ...(hasFolder && { projectsFolder: join(folder, "projects") }),
    scenario,
    record: (name, details) => records.push({ name, ...details }),
    onEvent: (event) => events.push(event),
    cancelTimeout: 1000,
    memory,
    agent: {
      catalog,
      onCatalogChange() {},
      restoreCatalog() {},
      refreshCatalog() {},
      connect() {
        throw new Error("The core has to use the connection that takes messages");
      },
      connectSteerable: open(connections),
      ...(offersTool && { offersTool: () => true }),
      canIsolate: (id) => id === "claude-code",
      connectIsolated: open(isolated) as (run: AgentRun, onMessage: (message: AgentMessage) => void) => Connection,
    },
  });
  const handle = <Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>) => core.handle(command);
  const items = (discussionId = "sidebar", query = "", sessionId: string | null = null) => core.knowledge.read(discussionId, sessionId, query).candidates;
  return {
    core, connections, isolated, events, records, handle, items,
    submit(text: string, { discussionId = "sidebar", id = "", agent = "claude-code", commentIds = [] as string[], draft = text } = {}) {
      const submissionId = id || `s${connections.length + 1}-${discussionId}`;
      expect(handle({ type: "message.submit", discussionId, submissionId, text, selection: { backendId: agent, modelId: null, thinkingId: null }, draft: { text: draft, commentIds } })).toMatchObject({ status: "accepted" });
      return connections.at(-1)!;
    },
    steer(connection: Connection, id: string, text: string) {
      expect(handle({ type: "message.steer", discussionId: connection.run.discussionId, runId: connection.run.runId, submissionId: id, text, draft: { text, commentIds: [] } })).toMatchObject({ status: "accepted" });
      return refsIn(connection.sent.get(id)!)[0]!;
    },
    /** A whole turn whose agent reports what the test makes of its reference. */
    turn(text: string, items: (ref: string) => unknown[] = () => [], options: { discussionId?: string; agent?: string } = {}) {
      const connection = this.submit(text, options);
      const made = items(refsIn(connection.run.prompt)[0]!);
      const reply = made.length > 0 ? connection.report(...made) : undefined;
      connection.say();
      connection.complete();
      return { connection, reply };
    },
    /** The states of everything that a discussion sees, without its IDs. */
    states: (discussionId = "sidebar", query = "") => items(discussionId, query).map(({ state, text }) => `${state}: ${text}`).sort(),
    edit(item: MemoryItem, edit: MemoryEdit, discussionId = "sidebar") {
      return core.knowledge.edit(discussionId, core.knowledge.read(discussionId, null).version, { id: item.id, revision: item.revision }, edit);
    },
    outcomes: () => records.filter(({ name }) => name === "memory.checked").map(({ reason }) => reason),
    quota: (quota: AgentQuota) => core.observeQuota(quota),
    comment(entryId: string, quote: string, text: string, id: string, discussionId = "sidebar") {
      const start = handle({ type: "workspace.get" }).entries.find((entry) => entry.id === entryId)!.text.indexOf(quote);
      const comment: PassageComment = { id, discussionId, entryId, start, end: start + quote.length, quote, place: 1, places: 1, text };
      expect(handle({ type: "comment.save", comment })).toEqual({ status: "accepted" });
      return comment;
    },
  };
}

export { runIdFor };
