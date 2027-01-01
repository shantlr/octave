import { stopChild } from "../../../tests/support/lifetime.ts";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { Worktrees, WorktreeError, type ImplementationKey, type WorktreeWriter } from "../../core/src/worktrees/index.ts";
import { createFixture, git, stateOf, makeDirty } from "../../core/test/worktrees/fixture.ts";
import { backendIds, type BackendId, type SessionEvent } from "../src/events.ts";
import { startAgent } from "../src/launch.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { providers, type Provider } from "../src/providers.ts";
import { Session } from "../src/session.ts";
import { trackedFolder } from "../../../tools/run-folders.ts";
import { forget, settle } from "./agents.ts";

/**
 * Real agents in checkouts of the worktree service. Uses your subscription: at most two short messages for each agent.
 *
 *     node --disable-warning=ExperimentalWarning packages/agent-acp/live/worktrees.ts --live [claude-code | codex] [--edit-only]
 *
 * First both agents edit the same file and commit, at the same time. Then, without --edit-only, the program that controls an agent is
 * killed during a command, and the script watches what is left and what recovery says about it.
 */
const tokenLimit = 200_000;
const small: Record<BackendId, { modelId: string; thinkingId: string | null }> = { "claude-code": { modelId: "haiku", thinkingId: null }, codex: { modelId: "gpt-6-luna", thinkingId: "low" } };

/** Octave itself starts agents that only read. These may write, in the most careful mode that allows it. */
const writers: Record<BackendId, Provider> = {
  "claude-code": {
    ...providers["claude-code"],
    mode: "acceptEdits",
    sessionMeta: { claudeCode: { options: { settingSources: [], strictMcpConfig: true, tools: ["Read", "Edit", "Write", "Bash"] } } },
  },
  codex: { ...providers.codex, mode: "workspace-write" },
};

/** Codex's sandbox ends at the checkout, and a commit writes to the original repository. */
function withGitFolders(provider: Provider, gitFolders: string[]): Provider {
  if (provider.backendId !== "codex") return provider;
  const config = JSON.parse(provider.env["CODEX_CONFIG"]!) as Record<string, unknown>;
  return { ...provider, env: { ...provider.env, CODEX_CONFIG: JSON.stringify({ ...config, sandbox_workspace_write: { writable_roots: gitFolders } }) } };
}

interface Turn {
  end: string;
  sessionId: string | null;
  tokens: number | null;
  costUsd: number | null;
  elapsedMs: number;
}

async function runAgent(backendId: BackendId, { binding: { path: cwd }, gitFolders }: WorktreeWriter, prompt: string, onEvent: (event: SessionEvent) => void): Promise<Turn> {
  const startedAt = performance.now();
  const turn: Turn = { end: "", sessionId: null, tokens: null, costUsd: null, elapsedMs: 0 };
  const provider = withGitFolders(writers[backendId], gitFolders);
  const session: Session = new Session({
    provider,
    adapter: startAgent(provider, import.meta.url, cwd),
    cwd,
    prompt,
    submissionId: `live-${process.pid}-${Date.now()}`,
    selection: small[backendId],
    limits: { tokens: tokenLimit },
    onEvent: (event) => {
      onEvent(event);
      if (event.type === "session") turn.sessionId = event.providerSessionId;
      if (event.type === "usage") Object.assign(turn, { tokens: reportedTokens([event.usage]), costUsd: event.usage.costUsd });
      // Nothing but what the messages below ask for.
      if (event.type === "permission") session.answer(event.key, /\bgit (add|commit|status|diff|log)\b|sleep 25|price\.txt/.test(`${event.title} ${event.detail}`) ? "allow" : "deny");
    },
  });
  const deadline = setTimeout(() => session.cancel(), 150_000);
  const end = await session.ended;
  clearTimeout(deadline);
  turn.end = end.type === "failed" ? end.reason : end.type;
  turn.elapsedMs = Math.round(performance.now() - startedAt);
  await session.close();
  return turn;
}

const describe = (event: SessionEvent) => (event.type === "text" ? `text ${JSON.stringify(event.text)}` : JSON.stringify(event)).slice(0, 260);
const quiet = new Set(["text", "native", "usage"]);

interface Process {
  pid: number;
  parent: number;
  command: string;
}

function listProcesses(): Process[] {
  const output = execFileSync("ps", ["-axww", "-o", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return output.split("\n").flatMap((line) => {
    const found = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    return found ? [{ pid: Number(found[1]), parent: Number(found[2]), command: found[3]! }] : [];
  });
}

/** Everything that these processes started, also after their own parent is gone. */
function grow(known: Map<number, string>, all: Process[]) {
  for (let size = -1; size !== known.size; ) {
    size = known.size;
    for (const { pid, parent, command } of all) if (known.has(parent) && !known.has(pid)) known.set(pid, command);
  }
}

function folderOf(pid: number) {
  try {
    return /^n(.*)$/m.exec(execFileSync("lsof", ["-w", "-a", "-d", "cwd", "-p", String(pid), "-Fn"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }))?.[1] ?? "?";
  } catch {
    return "?";
  }
}

const nameOf = (command: string) => command.replace(/\S*\//g, "").slice(0, 50);

if (process.argv[2] === "--hold") {
  process.stdin.resume().once("end", () => process.exit(1));
  // Stands in for Octave, and gets killed.
  const { root, key, backendId, prompt } = JSON.parse(process.argv[3]!) as { root: string; key: ImplementationKey; backendId: BackendId; prompt: string };
  const writer = await new Worktrees({ root }).openWriter(key);
  await runAgent(backendId, writer, prompt, (event) => console.log(JSON.stringify(event)));
  process.exit(0);
}
if (process.argv[2] !== "--live") {
  console.error("This uses your subscription. Add --live to run it.");
  process.exit(1);
}

const wanted = process.argv.slice(3);
if (wanted.some((word) => word !== "--edit-only" && !backendIds.some((id) => id === word))) throw new Error(`Unknown: ${wanted.join(" ")}`);
const isEditOnly = wanted.includes("--edit-only");
const chosen = backendIds.filter((id) => wanted.includes(id) || !backendIds.some((other) => wanted.includes(other)));
// Codex may always write to temporary folders, so a repository there would prove nothing.
const parent = join(dirname(sharedLedger), "live-worktrees");
mkdirSync(parent, { recursive: true, mode: 0o700 });
let retain = false;
const fixture = createFixture(trackedFolder(parent, "fixture-"));
const { repository, root } = fixture;
for (const [name, value] of [["user.name", "Test"], ["user.email", "test@example.invalid"], ["commit.gpgsign", "false"]] as const) git(repository, "config", name, value);
makeDirty(repository);
const before = stateOf(repository);
const ledger = new Ledger(sharedLedger);
const worktrees = new Worktrees({ root });
const keyOf = (backendId: BackendId) => ({ repositoryId: "live", implementationId: backendId });
const say = (backendId: BackendId, text: string) => console.log(`${backendId.padEnd(12)} ${text}`);
const sessions: { backendId: BackendId; path: string; sessionId: string }[] = [];
const problems: string[] = [];
const expect = (isTrue: boolean, text: string) => {
  console.log(`${isTrue ? "  ok  " : "  NO  "} ${text}`);
  if (!isTrue) problems.push(text);
};

try {
  console.log("— Both edit and commit at the same time");
  const bindings = await Promise.all(chosen.map((id) => worktrees.prepare({ ...keyOf(id), location: repository, baseRef: "main" })));
  const attempts = await ledger.reserveTogether(chosen, "worktrees: edit and commit", tokenLimit);
  await Promise.all(
    chosen.map(async (backendId, index) => {
      const { path } = bindings[index]!;
      const writer = await worktrees.openWriter(keyOf(backendId));
      const turn = await runAgent(backendId, writer, `In price.txt, replace 10 with ${backendId === "codex" ? 12 : 11}. Then run: git add price.txt && git commit -m "Change the price". Do nothing else, and answer with one word: done.`, (event) => quiet.has(event.type) || say(backendId, describe(event)));
      writer.release();
      if (turn.sessionId) sessions.push({ backendId, path, sessionId: turn.sessionId });
      settle(ledger, attempts[index]!, turn);
      say(backendId, `${turn.end}, ${turn.tokens} tokens, ${turn.elapsedMs} ms`);
    }),
  );
  for (const [index, backendId] of chosen.entries()) {
    const { path, branch, base } = bindings[index]!;
    expect(readFileSync(join(path, "price.txt"), "utf8").trim() === (backendId === "codex" ? "12" : "11"), `${backendId} changed its own file`);
    expect(git(path, "rev-list", "--count", `${base}..${branch}`) === "1", `${backendId} made one commit on its branch`);
    expect(git(path, "status", "--porcelain", "--ignored") === "", `${backendId} left nothing else behind`);
    expect((await worktrees.inspect(keyOf(backendId))).state === "ready", `the checkout of ${backendId} is ready`);
  }
  expect(JSON.stringify(stateOf(repository)) === JSON.stringify(before), "the original is unchanged");

  if (!isEditOnly) {
    console.log("\n— The controlling program is killed during a command");
    for (const [index, backendId] of chosen.entries()) await crash(backendId, bindings[index]!.path);
  }

  console.log("\n— Cleanup");
  for (const [index, backendId] of chosen.entries()) {
    const { path, branch } = bindings[index]!;
    if (git(path, "status", "--porcelain") !== "") git(path, "commit", "--quiet", "--all", "-m", "What the command wrote");
    const tip = git(repository, "rev-parse", branch);
    try {
      expect((await worktrees.cleanup(keyOf(backendId))).state === "removed" && git(repository, "rev-parse", branch) === tip, `the checkout of ${backendId} is gone and its commits are kept`);
    } catch (error) {
      if (!(error instanceof WorktreeError)) throw error;
      expect(false, `cleanup of ${backendId}: ${JSON.stringify(error.blockers.map(({ code, count }) => ({ code, count })))}`);
    }
  }
  expect(JSON.stringify(stateOf(repository)) === JSON.stringify(before), "the original is still unchanged");
} finally {
  // Claude Code finds a session only from its folder, and the checkout can be gone.
  for (const { backendId, path, sessionId } of sessions) {
    mkdirSync(path, { recursive: true });
    await forget(backendId, path, sessionId);
  }
  console.log("today", ledger.today());
  ledger.close();
  if (!retain) fixture.remove();
}
console.log(problems.length === 0 ? "\nPassed." : `\n${problems.length} not as expected:\n${problems.map((text) => `  ${text}`).join("\n")}`);
process.exitCode = problems.length === 0 ? 0 : 1;

async function crash(backendId: BackendId, path: string) {
  const attempt = await ledger.reserve(backendId, "worktrees: killed during a command", tokenLimit);
  const startedAt = performance.now();
  const prompt = "Run exactly this one command in the foreground and wait for it: sleep 25 && echo late >> price.txt";
  const holder = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", import.meta.filename, "--hold", JSON.stringify({ root, key: keyOf(backendId), backendId, prompt })], { stdio: ["pipe", "pipe", "inherit"] });
  let recovered = false;
  try {
    const known = new Map<number, string>([[holder.pid!, "holder"]]);
    let sessionId: string | null = null;
    createInterface({ input: holder.stdout }).on("line", (line) => {
      const event = JSON.parse(line) as SessionEvent;
      if (event.type === "session") sessionId = event.providerSessionId;
      if (!quiet.has(event.type)) say(backendId, describe(event));
    });

    // The command itself is the proof that the agent is in the middle of something.
    const isSleeping = () => {
      const all = listProcesses();
      grow(known, all);
      return all.some(({ pid, command }) => known.has(pid) && /^sleep 25/.test(command));
    };
    const end = Date.now() + 90_000;
    while (!isSleeping() && holder.exitCode === null && Date.now() < end) await sleep(200);
    const isInTheMiddle = isSleeping();
    expect(isInTheMiddle, `${backendId} was in the middle of a command`);
    for (const [pid, command] of known) say(backendId, `  runs in ${folderOf(pid) === path ? "the checkout" : folderOf(pid).replace(fixture.folder, "…")}: ${nameOf(command)}`);
    await stopChild(holder);
    known.delete(holder.pid!);
    ledger.finish(attempt, { end: "killed", elapsedMs: Math.round(performance.now() - startedAt), tokens: null, costUsd: null });
    if (sessionId) sessions.push({ backendId, path, sessionId });

    const killedAt = performance.now();
    let last = "";
    let freedAt: number | undefined;
    let text = readFileSync(join(path, "price.txt"), "utf8");
    while (performance.now() - killedAt < 35_000) {
      const all = listProcesses();
      grow(known, all);
      const alive = all.filter(({ pid }) => known.has(pid));
      const { writer } = await worktrees.recover(keyOf(backendId));
      const now = readFileSync(join(path, "price.txt"), "utf8");
      if (writer === "none") freedAt ??= performance.now() - killedAt;
      const line = `writer ${writer}, still running: ${alive.map(({ pid, command }) => `${nameOf(command)}${folderOf(pid) === path ? "" : " (elsewhere)"}`).join(", ") || "nothing"}${now === text ? "" : ", THE FILE CHANGED"}`;
      if (line !== last) say(backendId, `  +${((performance.now() - killedAt) / 1000).toFixed(1)} s  ${line}`);
      if (freedAt !== undefined && (alive.length > 0 || now !== text)) problems.push(`${backendId}: the checkout was free while something still ran or wrote`);
      text = now;
      last = line;
      await sleep(400);
    }
    expect(freedAt !== undefined, `recovery freed the checkout of ${backendId} ${freedAt === undefined ? "" : `after ${(freedAt / 1000).toFixed(1)} s`}`);
    if (listProcesses().some(({ pid }) => known.has(pid))) throw Error(`Cannot confirm process ownership. Retained ${fixture.folder}`);
    if (freedAt === undefined) await worktrees.recover(keyOf(backendId));
    recovered = true;
  } finally {
    if (!recovered) retain = true;
    await stopChild(holder);
  }
}
