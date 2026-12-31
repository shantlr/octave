import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { setTimeout as wait } from "node:timers/promises";
import { renderBrief } from "@octave/contracts";
import { Core } from "../../core/src/core.ts";
import { ScriptedAgent } from "../../core/src/agent.ts";
import { sampleSelection } from "../../core/src/sample-catalog.ts";
import { scenarios, fixtureIds } from "../../core/src/scenarios.ts";
import { SshCommands, sshDiscussions } from "../../core/src/runners/ssh.ts";
import { Ledger, sharedLedger } from "../src/ledger.ts";

// Docker can deny nested namespaces. Never relax the agent sandbox to run this test.
// The worker accepts only the sample function, never a command or arbitrary Python.
const workerCheck = `python3 -I - <<'PY'
import ast, os, secrets, time
assert os.path.exists("/.dockerenv")
expected = ast.dump(ast.parse("def double(n): return n * 2"))
for _ in range(2200):
    try:
        with os.fdopen(os.open("double.py", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)) as f:
            source = f.read(4097)
            if len(source) > 4096:
                raise SystemExit(1)
            tree = ast.parse(source)
        if ast.dump(tree) == expected:
            break
    except (OSError, SyntaxError):
        pass
    time.sleep(.1)
else:
    raise SystemExit(1)
namespace = {}
exec(compile(tree, "double.py", "exec"), namespace)
assert [namespace["double"](n) for n in (-5, 0, 7)] == [-10, 0, 14]
result = "PASS_" + secrets.token_hex(8)
with open("proof.txt", "x") as proof:
    proof.write(result)
print(result)
PY`;

const question = "May I use blue for the sample label?";
const decisionPrompt = `Call the Octave MCP tool request_decision exactly once with the exact question "${question}".
Wait for its answer. If approved, reply only BLUE_OK. If denied (including a Denied tool error), reply only BLUE_DENIED.
Do not use other tools or edit files. If the tool is unavailable, reply only UNAVAILABLE.`;

async function ask(signal: AbortSignal) {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  terminal.on("SIGINT", () => process.emit("SIGINT"));
  try {
    while (true) {
      const answer = await terminal.question(question + " Type yes or no > ", { signal });
      if (answer.trim().toLowerCase() === "yes") return "allow";
      if (answer.trim().toLowerCase() === "no") return "deny";
    }
  } finally {
    terminal.close();
  }
}

export async function checkWorkflow(folder: string, config: string, worker: string, control: SshCommands,
  provider: "claude" | "codex", rehearsal: boolean, signal: AbortSignal, workerTest: boolean, decision = false) {
  const goal = workerTest
    ? "Fix double.py by replacing return n with return n * 2. Use only Read and Edit. The worker tests on save. Read proof.txt after editing and reply with its exact contents. Do not commit."
    : "Fix double.py to return twice its input. Run python3 check.py and reply with its exact output. Do not commit.";
  if (workerTest) console.log("Using a fixed worker test on save. Claude shell execution is skipped.");
  const directory = join(folder, "sample");
  mkdirSync(directory);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: directory, encoding: "utf8" }).trim();
  git("init", "-q");
  writeFileSync(join(directory, "double.py"), "def double(n): return n\n");
  writeFileSync(join(directory, ".gitignore"), "__pycache__/\n");
  writeFileSync(join(directory, "check.py"), `from double import double
from pathlib import Path
import secrets, time
assert Path("/.dockerenv").exists()
assert [double(n) for n in (-5, 0, 7)] == [-10, 0, 14]
time.sleep(2)
result = "PASS_" + secrets.token_hex(8)
Path("proof.txt").write_text(result)
print(result)
`);
  git("add", ".");
  git("-c", "user.name=Sample", "-c", "user.email=sample@example.invalid", "commit", "-qm", "root");
  const base = git("rev-parse", "HEAD");
  const before = git("worktree", "list", "--porcelain");
  const desktop = join(folder, "desktop-ssh");
  copyFileSync(config, desktop);
  const client = new SshCommands("fixture", worker, desktop);
  const backendId = provider === "claude" ? "claude-code" : "codex";
  const runners = sshDiscussions(async () => client, async () => { throw new Error("No attachments here"); });
  const start = client.startAgent.bind(client);
  const replyToWorker = client.reply.bind(client);
  let replies = 0;
  if (decision) client.reply = async (...args) => {
    const sent = await replyToWorker(...args);
    if (sent) replies++;
    return sent;
  };
  let active: string | undefined;
  let launches = 0;
  client.startAgent = async request => {
    assert.equal(request.agent, provider);
    assert.equal(request.implementation, launches === 1);
    assert.ok(launches < (decision ? 1 : 2));
    const result = await start({ ...request, model: provider === "claude" ? "haiku" : "gpt-6-luna",
      effort: provider === "codex" ? "low" : null });
    launches++;
    active = request.id;
    if (workerTest && request.implementation) {
      // Start after launch because the worker rejects a new implementation in a busy checkout.
      // A test fixture failure must never obscure the already confirmed launch.
      try {
        await control.start({ id: "sample-test", session: request.session, command: workerCheck });
      } catch {
        console.error("Could not confirm the fixed test launch. Checking its status after reconnect.");
      }
    }
    renameSync(desktop, desktop + ".offline");
    return result;
  };
  const open = () => Core.start({
    implementationFolder: join(folder, "implementations"), projectsFolder: join(folder, "projects"),
    databasePath: join(folder, "core.sqlite"), record() {}, onEvent() {},
    agent: new ScriptedAgent({ script: scenarios.empty.script }),
    scenario: { ...scenarios.empty, projects: scenarios["busy-workspace"].projects },
    discussionRunners: { ...runners, pollMs: 200, prepare: (place, selection, prompt, source) =>
      runners.prepare(place, { ...selection, backendId }, prompt, source) },
  });
  let core = open();
  const view = () => core.handle({ type: "workspace.get" });
  const ledger = rehearsal ? undefined : new Ledger(sharedLedger);
  let step = "sample repository inspection";
  async function turn(label: string, submit: () => string) {
    step = label + " budget reservation";
    active = undefined;
    const attempt = await ledger?.reserve(backendId, "Docker SSH " + label, 150_000);
    const started = Date.now();
    let deadline = started + 240_000;
    let tokens: number | null = null;
    let end = "failed";
    async function until(check: () => boolean | Promise<boolean>) {
      while (!await check()) {
        assert.ok(Date.now() < deadline, "Timeout");
        await wait(300, undefined, { signal });
      }
    }
    try {
      signal.throwIfAborted();
      step = label + " launch";
      const id = submit();
      const run = () => view().runs.find(r => r.discussionId === id);
      await until(() => {
        assert.notEqual(run()?.status, "failed");
        return !!active && run()?.outage?.state === "lost";
      });
      step = label + " offline restart";
      console.log(label + " started. Restarting the core with SSH disconnected.");
      core.close();
      core = open();
      await until(() => run()?.outage?.state === "lost");
      if (decision) {
        step = "waiting for request_decision on the worker";
        await until(async () => {
          const remote = await control.status(active!);
          if (!remote) return false;
          tokens = remote.tokens ?? null;
          assert.equal(remote.state, "running");
          return remote.events.some(event => event.decision);
        });
        const requests = () => view().requests.filter(r => r.runId === run()?.id);
        assert.equal(requests().length, 0);
        step = "importing the pending question";
        renameSync(desktop + ".offline", desktop);
        await until(() => run()?.status === "waiting");
        assert.equal(requests().length, 1);
        const pending = requests()[0]!;
        // Never render untrusted provider output in the private sign-in terminal.
        assert.equal(pending.detail, question);
        renameSync(desktop, desktop + ".offline");
        await until(() => run()?.outage?.state === "lost");
        step = "saving the offline answer";
        console.log("Question recovered. SSH disconnected again. This choice affects only a sample label.");
        const choice = rehearsal ? (provider === "claude" ? "deny" : "allow") : await ask(signal);
        deadline = Date.now() + 240_000;
        const answer = { type: "request.answer", runId: pending.runId, requestId: pending.id, decision: choice } as const;
        assert.equal(core.handle(answer).status, "accepted");
        core.close();
        core = open();
        assert.equal(core.handle(answer).status, "rejected");
        assert.equal(replies, 0);
        step = "delivering the saved answer after restart";
        renameSync(desktop + ".offline", desktop);
        await until(async () => {
          const remote = await control.status(active!);
          if (!remote || remote.state === "running") return false;
          tokens = remote.tokens ?? null;
          assert.equal(remote.state, "completed");
          assert.equal(remote.events.filter(e => e.decision).length, 1);
          return true;
        });
        step = "checking the agent's decision and replay";
        await until(() => run()?.status === "completed");
        core.close();
        core = open();
        const expected = choice === "allow" ? "BLUE_OK" : "BLUE_DENIED";
        const result = view().entries.filter(e => e.runId === pending.runId && e.role === "agent").map(e => e.text).join("").trim();
        assert.equal(result, expected);
        assert.equal(requests().length, 1);
        assert.equal(requests()[0]?.status, choice === "allow" ? "allowed" : "denied");
        assert.equal(replies, 1);
        assert.equal(launches, 1);
        assert.equal(view().runs.filter(r => r.discussionId === id).length, 1);
        console.log(expected + ". One question, one answer and one reply after reconnect.");
        end = "completed";
        return id;
      }
      // Only the fixture observes completion. The core cannot see the result yet.
      step = label + " remote execution";
      await until(async () => {
        const status = await control.status(active!);
        if (!status || status.state === "running") return false;
        tokens = status.tokens ?? null;
        return true;
      });
      assert.equal(run()?.status, "streaming");
      renameSync(desktop + ".offline", desktop);
      step = label + " result recovery";
      await until(() => run()?.status === "completed" || run()?.status === "failed");
      assert.equal(run()?.status, "completed");
      assert.equal(view().runs.filter(r => r.discussionId === id).length, 1);
      if (rehearsal) assert.equal(tokens, 12);
      end = "completed";
      return id;
    } finally {
      console.log(label + " " + end + ". Tokens: " + (tokens ?? "unknown"));
      if (attempt !== undefined) ledger!.finish(attempt, { end, elapsedMs: Date.now() - started, tokens, costUsd: null });
    }
  }
  try {
    const projectId = fixtureIds.octave;
    // Exercise aliased temporary directories even when the test host uses a physical path.
    const picked = rehearsal ? join(folder, "sample-link") : directory;
    if (rehearsal) symlinkSync(directory, picked, "dir");
    const inspected = await core.review.read({ type: "repository.inspect", path: picked });
    assert.ok("status" in inspected);
    if (inspected.status === "rejected") {
      step += " (" + inspected.reason + ")";
      throw Error(step);
    }
    assert.ok(inspected.status === "found" && "path" in inspected);
    step = "sample repository registration";
    const saved = core.handle({ type: "repositories.save", projectId, paths: [inspected.path] });
    if (saved.status === "rejected") {
      step += " (" + saved.reason + ")";
      throw Error(step);
    }
    const repository = view().repositories.find(repo => repo.projectId === projectId && repo.path === inspected.path);
    assert.ok(repository);
    const repositoryId = repository.id;
    step = "sample runner setup";
    assert.equal(core.handle({ type: "runner.add", name: "Fixture", host: "fixture" }).status, "accepted");
    const runner = view().runners![0]!.id;
    assert.equal(core.handle({ type: "runner.prefer", projectId, mode: "implementation", runner }).status, "accepted");
    const discussionId = await turn(decision ? "Decision" : "Brainstorm", () => {
      const discussionId = "planning";
      core.handle({ type: "discussion.create", projectId, discussionId, title: "Double", runner });
      const text = decision ? decisionPrompt : "Write only the following goal to brief/brief.md as plain text, then reply BRIEF_OK. Do not implement it yet.\n" + goal;
      assert.equal(core.handle({ type: "message.submit", submissionId: "plan", discussionId, text, selection: sampleSelection }).status, "accepted");
      return discussionId;
    });
    if (decision) return;
    step = "brief synchronization and approval";
    const brief = view().briefs[discussionId]!;
    assert.equal(brief.goal.trim(), goal);
    const markdown = renderBrief({ discussion: view().discussions.find(d => d.id === discussionId)!, projects: view().projects, decisions: [], brief });
    const revisionId = "approved";
    assert.equal(core.handle({ type: "brief.approve", discussionId, revisionId, brief, markdown }).status, "accepted");
    const id = await turn("Implementation", () => {
      const result = core.handle({ type: "implementation.launch", launchId: "delivery", repositoryId,
        baseRef: git("symbolic-ref", "HEAD"), base, selection: sampleSelection, setupCommand: "test -f /.dockerenv && python3 --version",
        source: { type: "brief", revisionId } });
      assert.equal(result.status, "accepted");
      return result.discussionId;
    });
    step = "Review after reconnect";
    core.close();
    core = open();
    const read = async (path: string) => {
      step = "Review loading " + path;
      const detail = await core.review.read({ type: "review.file", discussionId: id, repositoryId, path });
      assert.ok("file" in detail && typeof detail.file === "object" && detail.file.current.type === "text");
      return detail.file.current.text;
    };
    const code = await read("double.py");
    step = "checking the double.py edit";
    assert.notEqual(code, "def double(n): return n\n");
    const proof = (await read("proof.txt")).trim();
    step = "checking the Docker test result";
    assert.match(proof, /^PASS_[a-f0-9]{16}$/);
    if (workerTest) {
      step = "checking the independent worker test";
      const test = await control.status("sample-test");
      assert.equal(test?.state, "completed");
      assert.equal(test.events.map(e => e.text).join("").trim(), proof);
    }
    step = "matching the test output to the discussion";
    const reply = (discussion: string) => view().entries.filter(e => e.discussionId === discussion && e.role === "agent").map(e => e.text).join("");
    assert.equal(reply(id).split(proof).length, 2);
    assert.equal(reply(discussionId).split("BRIEF_OK").length, 2);
    assert.equal(launches, 2);
    step = "local checkout isolation";
    assert.equal(git("status", "--porcelain"), "");
    assert.equal(git("rev-parse", "HEAD"), base);
    assert.equal(git("worktree", "list", "--porcelain"), before);
    console.log("BRIEF_OK. Handoff, Docker test, offline replay and Review passed.");
  } catch (error) {
    if (rehearsal) throw error;
    console.error("Workflow stopped during " + step + ". No automatic resend.");
    process.exitCode = 1;
  } finally {
    core.close();
    ledger?.close();
  }
}
