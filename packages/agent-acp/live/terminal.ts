import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { lifetime, release, type Cleanup } from "../../../tests/support/lifetime.ts";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { listProcesses } from "../../../apps/desktop/src/main/terminal/process-tree.ts";
import { Terminals } from "../../../apps/desktop/src/main/terminal/terminals.ts";
import { Worktrees, type WorktreeWriter } from "../../core/src/worktrees/index.ts";
import { createFixture, git, makeDirty, stateOf } from "../../core/test/worktrees/fixture.ts";
import { backendIds, type BackendId, type SessionEvent } from "../src/events.ts";
import { startAgent } from "../src/launch.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { providers, type Provider } from "../src/providers.ts";
import { Session } from "../src/session.ts";
import { trackedFolder } from "../../../tools/run-folders.ts";
import { forget, settle } from "./agents.ts";

/**
 * A person works in the terminal of a checkout while a real agent works there too. Uses your subscription: one short message for each agent.
 *
 *     node --disable-warning=ExperimentalWarning packages/agent-acp/live/terminal.ts --live [claude-code | codex]
 *     node --disable-warning=ExperimentalWarning packages/agent-acp/live/terminal.ts --rehearse      # a script plays the agents
 *
 * The terminal and the agent are children of the same process, as in Octave. In the middle of the agent's command, the terminal is stopped.
 */
const tokenLimit = 200_000;
const small: Record<BackendId, { modelId: string; thinkingId: string | null }> = { "claude-code": { modelId: "haiku", thinkingId: null }, codex: { modelId: "gpt-6-luna", thinkingId: "low" } };
const priceOf = (backendId: BackendId) => (backendId === "codex" ? "12" : "11");

/** The same rights as in worktrees.ts. */
function writerFor(backendId: BackendId, gitFolders: string[]): Provider {
  if (backendId === "claude-code") {
    return { ...providers[backendId], mode: "acceptEdits", sessionMeta: { claudeCode: { options: { settingSources: [], strictMcpConfig: true, tools: ["Read", "Edit", "Write", "Bash"] } } } };
  }
  const config = JSON.parse(providers.codex.env["CODEX_CONFIG"]!) as Record<string, unknown>;
  return { ...providers.codex, mode: "workspace-write", env: { ...providers.codex.env, CODEX_CONFIG: JSON.stringify({ ...config, sandbox_workspace_write: { writable_roots: gitFolders } }) } };
}

interface Turn {
  end: string;
  sessionId: string | null;
  tokens: number | null;
  costUsd: number | null;
  elapsedMs: number;
  /** All that Octave got from the agent. */
  events: string;
}

async function runAgent(backendId: BackendId, { binding: { path: cwd }, gitFolders }: WorktreeWriter): Promise<Turn> {
  const startedAt = performance.now();
  const turn: Turn = { end: "", sessionId: null, tokens: null, costUsd: null, elapsedMs: 0, events: "" };
  const price = priceOf(backendId);
  if (isRehearsal) {
    // The delay is real. Only a surviving test may write and commit.
    const child = spawn("/bin/sleep", ["14"], { cwd, stdio: "inherit" });
    const [code] = await once(child, "exit");
    if (code !== 0) throw Error("Rehearsal was interrupted");
    writeFileSync(join(cwd, "price.txt"), price + "\n");
    git(cwd, "add", "price.txt");
    git(cwd, "commit", "--quiet", "-m", "Change the price");
    turn.end = "completed";
    return turn;
  }
  const provider = writerFor(backendId, gitFolders);
  const session: Session = new Session({
    provider,
    adapter: startAgent(provider, import.meta.url, cwd),
    cwd,
    prompt: `First run exactly this command in the foreground and wait for it: sleep 14. Then replace 10 with ${price} in price.txt. Then run: git add price.txt && git commit -m "Change the price". Do nothing else, and answer with one word: done.`,
    submissionId: `live-${process.pid}-${Date.now()}`,
    selection: small[backendId],
    limits: { tokens: tokenLimit },
    onEvent: (event: SessionEvent) => {
      turn.events += `${JSON.stringify(event)}\n`;
      if (event.type === "session") turn.sessionId = event.providerSessionId;
      if (event.type === "usage") Object.assign(turn, { tokens: reportedTokens([event.usage]), costUsd: event.usage.costUsd });
      if (event.type === "permission") session.answer(event.key, /\bgit (add|commit|status|diff|log)\b|sleep 14|price\.txt/.test(`${event.title} ${event.detail}`) ? "allow" : "deny");
    },
  });
  const deadline = setTimeout(() => session.cancel(), 150_000);
  const end = await session.ended.finally(async () => {
    clearTimeout(deadline);
    await session.close();
  });
  turn.end = end.type === "failed" ? end.reason : end.type;
  turn.elapsedMs = Math.round(performance.now() - startedAt);
  return turn;
}

/** What the agent itself keeps of a session, which Octave does not see. */
function transcriptsOf(sessionId: string) {
  return [join(homedir(), ".claude", "projects"), join(homedir(), ".codex", "sessions")].flatMap((folder) => {
    try {
      return readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((name) => name.includes(sessionId) && name.endsWith(".jsonl")).map((name) => readFileSync(join(folder, name), "utf8"));
    } catch {
      return [];
    }
  });
}

const mode = process.argv[2];
if (mode !== "--live" && mode !== "--rehearse") {
  console.error("This uses your subscription. Add --live to run it, or --rehearse to try it without an agent.");
  process.exit(1);
}
const isRehearsal = mode === "--rehearse";
const wanted = process.argv.slice(3);
const chosen = backendIds.filter((id) => wanted.length === 0 || wanted.includes(id));
if (wanted.some((word) => !backendIds.some((id) => id === word))) throw new Error(`Unknown: ${wanted.join(" ")}`);

// Codex may always write to temporary folders, so a repository there would prove nothing.
const parent = join(dirname(sharedLedger), "live-worktrees");
mkdirSync(parent, { recursive: true, mode: 0o700 });
const fixture = createFixture(trackedFolder(parent, "fixture-"));
const { repository, root } = fixture;
for (const [name, value] of [["user.name", "Test"], ["user.email", "test@example.invalid"], ["commit.gpgsign", "false"]] as const) git(repository, "config", name, value);
makeDirty(repository);
const before = stateOf(repository);
const ledger = new Ledger(sharedLedger);
const worktrees = new Worktrees({ root });
const keyOf = (backendId: string) => ({ repositoryId: "live", implementationId: backendId });
const terminals = new Terminals({
  // The login shell of the person, as in Octave.
  resolve: async ({ discussionId }) => {
    const { state, binding, issue } = await worktrees.inspect(keyOf(discussionId));
    const place = { title: discussionId, repository: { name: "live", path: repository } };
    if (state !== "ready") return { status: "unavailable", code: issue?.code ?? state, message: issue?.message ?? "", ...place };
    return { status: "ready", ...place, checkout: { path: binding.path, branch: binding.branch, commonDir: binding.repository.commonDir } };
  },
  folder: fixture.folder,
});
const sessions: { backendId: BackendId; path: string; sessionId: string }[] = [];
const problems: string[] = [];
const expect = (isTrue: boolean, text: string) => {
  console.log(`${isTrue ? "  ok  " : "  NO  "} ${text}`);
  if (!isTrue) problems.push(text);
};
async function until(check: () => unknown, seconds: number) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(150)) if (await check()) return true;
  return false;
}

let views = 0;
async function openTerminal(id: string) {
  const viewId = `view-${(views += 1)}`;
  let text = "";
  const place = { discussionId: id, repositoryId: "live" };
  const { status } = await terminals.startShell({ ...place, tabId: `tab-${views}`, viewId, cols: 160, rows: 40 }, {
    owner: null,
    send: (event) => {
      if ("data" in event) text += event.data;
      if (event.type === "output") terminals.reportDrawn(viewId, event.data.length);
    },
  });
  return { status, text: () => text, type: (line: string) => terminals.input(viewId, `${line}\r`) };
}
/** The shell joins the halves, so what was typed never looks like the answer. */
const secret = (id: string) => ({ command: `echo 'PRINTED-in-''the-terminal-of-${id}'`, printed: `PRINTED-in-the-terminal-of-${id}` });

/** The agent's own command, found among all children of this process but not in the terminal. */
async function agentSleep(path: string) {
  const rows = (await listProcesses()) ?? [];
  return rows.filter(({ name }) => name === "sleep").find(({ pid }) => {
    try {
      return execFileSync("lsof", ["-w", "-a", "-d", "cwd", "-p", String(pid), "-Fn"], { encoding: "utf8", env: { ...process.env, LC_ALL: "en_US.UTF-8" } }).normalize("NFC").includes(path.normalize("NFC"));
    } catch {
      return false;
    }
  });
}

const cleanup: Cleanup[] = [async () => {
  const remaining = await terminals.close();
  if (remaining.length) throw Error(`Still running in ${fixture.folder}: ${remaining.join(", ")}`);
}];
const errors: unknown[] = [];
try {
  const owner = await lifetime();
  cleanup.push(owner.close);
  const attempts = isRehearsal ? [] : await ledger.reserveTogether(chosen, "terminal: a person and an agent in one checkout", tokenLimit);
  const results = await Promise.allSettled(
    chosen.map(async (id, index) => {
      const { path, branch, base } = await worktrees.prepare({ ...keyOf(id), location: repository, baseRef: "main" });
      const { command, printed } = secret(id);
      const first = await openTerminal(id);
      first.type(command);
      first.type(`'${process.execPath}' -e 'console.log("server " + "ready"); ${owner.node}'`);
      expect(await until(() => first.text().includes(printed) && first.text().includes("server ready"), 15), `${id}: the person printed something and started a server`);

      const writer = await worktrees.openWriter(keyOf(id));
      const running = runAgent(id, writer).finally(() => writer.release());
      cleanup.unshift(() => running);
      let isOver = false;
      void running.then(() => (isOver = true), () => (isOver = true));
      let command14: Awaited<ReturnType<typeof agentSleep>>;
      expect(await until(async () => isOver || (command14 = await agentSleep(path)), 100) && !isOver, `${id}: the agent is in the middle of a command`);
      const programs = await terminals.running(id);
      expect(programs.length === 1 && programs[0]!.name === "node", `${id}: the terminal reports only the server of the person`);

      const release = await terminals.holdClosed(id);
      const after = (await listProcesses())!;
      expect(command14 !== undefined && after.some(({ pid, started }) => pid === command14!.pid && started === command14!.started) && !isOver, `${id}: stopping the terminal left the agent's command alone`);
      expect((await terminals.running(id)).length === 0, `${id}: the shell and the server ended`);
      release();
      const second = await openTerminal(id);

      const turn = await running;
      if (turn.sessionId) sessions.push({ backendId: id, path, sessionId: turn.sessionId });
      if (!isRehearsal) settle(ledger, attempts[index]!, turn);
      console.log(`       ${id}: ${turn.end}, ${turn.tokens} tokens, ${turn.elapsedMs} ms`);
      expect(turn.end === "completed" && git(path, "rev-list", "--count", `${base}..${branch}`) === "1", `${id}: the agent finished and made one commit`);

      second.type("git log --oneline -1; echo price=(cat price.txt)=; echo price=$(cat price.txt)=");
      expect(await until(() => second.text().includes("Change the price") && second.text().includes(`price=${priceOf(id)}=`), 10), `${id}: the new terminal outlived the agent and shows its commit`);

      const kept = turn.sessionId ? transcriptsOf(turn.sessionId) : [];
      if (!isRehearsal) expect(turn.events.length > 0 && kept.length > 0 && kept.every((text) => text.includes("sleep 14")), `${id}: ${kept.length} transcript of the agent was found and read`);
      expect(![turn.events, ...kept].some((text) => text.includes(printed) || text.includes("server ready")), `${id}: nothing of the terminal is in the events or the transcript of the agent`);
    }),
  );
  expect(JSON.stringify(stateOf(repository)) === JSON.stringify(before), "the original is unchanged");
  for (const id of chosen) {
    const release = await terminals.holdClosed(id);
    const outcome = await worktrees.cleanup(keyOf(id)).then(({ state }) => state, (error: { blockers?: { code: string }[] }) => JSON.stringify(error.blockers?.map(({ code }) => code)));
    release();
    expect(outcome === "removed", `${id}: the cleanup after closing the terminal: ${outcome}`);
  }
  for (const result of results) if (result.status === "rejected") errors.push(result.reason);
} catch (error) {
  errors.push(error);
} finally {
  await release([
    ...cleanup,
    ...sessions.map(({ backendId, path, sessionId }) => async () => {
      mkdirSync(path, { recursive: true });
      await forget(backendId, path, sessionId);
    }),
    () => worktrees.close(),
    () => console.log("today", ledger.today()),
    () => ledger.close(),
  ], errors);
  fixture.remove();
}
console.log(problems.length === 0 ? "\nPassed." : `\n${problems.length} not as expected:\n${problems.map((text) => `  ${text}`).join("\n")}`);
process.exit(problems.length === 0 ? (process.exitCode ?? 0) : 1);
