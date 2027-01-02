import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { setTimeout as wait } from "node:timers/promises";
import { briefOf, renderBrief, type AgentSelection } from "@octave/contracts";
import { fixtureIds } from "../../core/src/scenarios.ts";
import { octave, type Agents } from "../../../tools/runner-octave.ts";
import type { Turn } from "../../../tools/runner-agents.ts";
import type { Fixture } from "../../../tools/vps-fixture.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import "./sleep.ts";

/** `smoke`: one short reply. `decision`: a question, a correction while it waits, and an answer without a connection. `workflow`: a brief and its implementation. */
export type VpsTest = "smoke" | "decision" | "workflow";
type Provider = "claude" | "codex";

// Docker can deny nested namespaces. Never relax the agent sandbox to run this test.
// The fixed test accepts only the sample function, never a command or arbitrary Python.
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
Wait for its answer. Then reply with one short sentence that contains BLUE_OK if approved, or BLUE_DENIED if denied (including a Denied tool error).
Do not use other tools or edit files. If the tool is unavailable, reply only UNAVAILABLE.`;
const correction = "Also add the word TABS at the end of your answer.";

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

const goals = {
  /** Claude Code cannot run commands where Docker denies its sandbox. */
  fixedTest: "Fix double.py by replacing return n with return n * 2. Use only Read and Edit. The runner tests on save. Read proof.txt after editing and reply with its exact contents. Do not commit.",
  ownTest: "Fix double.py to return twice its input. Run python3 check.py and reply with its exact output. Do not commit.",
};

/** An agent of the rehearsal. */
export async function playVpsTest({ agent, prompt, cwd, say, sh, reads }: Turn) {
  if (prompt.includes("BLUE_DENIED")) {
    const answer = await agent.callTool("octave", "request_decision", { question });
    assert.ok(answer.includes("Denied") || answer.includes("Approved"), answer);
    assert.ok((await reads()).includes("TABS"));
    say(`${answer.includes('"isError":true') ? "BLUE_DENIED" : "BLUE_OK"} TABS`);
  } else if (prompt.includes("Fix double.py") && cwd.includes("/brainstorm-")) {
    // Long enough for the test to take the connection away.
    await wait(4000);
    sh(`mkdir -p brief && printf '%s' '${Object.values(goals).find((goal) => prompt.includes(goal))!}' > brief/brief.md`);
    say("BRIEF_OK");
  } else if (prompt.includes("Fix double.py")) {
    await wait(4000);
    sh("echo 'def double(n): return n * 2' > double.py");
    say(sh(prompt.includes(goals.fixedTest) ? "for i in $(seq 1 100); do test -s proof.txt && break; sleep .1; done; cat proof.txt" : "python3 check.py").trim());
  } else say("OCTAVE_OK");
}

/** Runs inside the disposable host of the recorder, while its verified login still exists. */
export async function checkVps(fixture: Fixture, agents: Pick<Agents, "client" | "runtime">, provider: Provider, test: VpsTest, { isRehearsal, hasFixedTest, signal }: { isRehearsal: boolean; hasFixedTest: boolean; signal: AbortSignal }) {
  const backendId = provider === "claude" ? "claude-code" : "codex";
  const selection: AgentSelection = provider === "claude" ? { backendId, modelId: "haiku", thinkingId: null } : { backendId, modelId: "gpt-6-luna", thinkingId: "low" };
  const app = await octave(fixture, agents);
  const ledger = isRehearsal ? undefined : new Ledger(sharedLedger);
  let step = "preparation";
  const isWorking = () => fixture.admin("cat /proc/[0-9]*/cmdline 2>/dev/null | tr '\\0' ' ' | grep -c 'mj[s] supervise' || true") !== "0";
  const until = async (check: () => boolean, seconds = isRehearsal ? 40 : 240) => {
    for (const end = Date.now() + seconds * 1000; !check(); await wait(300, undefined, { signal })) assert.ok(Date.now() < end, "Timeout");
  };
  const runOf = (discussionId: string) => app.lastRun(discussionId);
  const isAway = (discussionId: string) => runOf(discussionId)?.outage?.state === "lost";
  const replyOf = (discussionId: string) => app.view().entries.filter((entry) => entry.discussionId === discussionId && entry.role === "agent").map(({ text }) => text).join("").trim();
  const completed = async (discussionId: string) => {
    await until(() => !["streaming", "waiting"].includes(runOf(discussionId).status));
    assert.equal(runOf(discussionId).status, "completed");
    assert.equal(app.view().runs.filter((run) => run.discussionId === discussionId).length, 1);
  };

  /** One run, which counts before it starts. */
  async function turn(label: string, submit: () => string, work: (discussionId: string) => Promise<void>) {
    step = label;
    const attempt = await ledger?.reserve(backendId, `Docker SSH ${label}`, 150_000);
    const started = Date.now();
    let discussionId: string | undefined;
    let end = "failed";
    try {
      signal.throwIfAborted();
      discussionId = submit();
      await until(() => runOf(discussionId!) !== undefined);
      await work(discussionId);
      end = "completed";
      return discussionId;
    } finally {
      const usage = discussionId && runOf(discussionId)?.usage;
      const tokens = usage ? reportedTokens([usage]) : null;
      console.log(`${label} ${end}. Tokens: ${tokens ?? "unknown"}`);
      if (attempt !== undefined) ledger!.finish(attempt, { end, elapsedMs: Date.now() - started, tokens, costUsd: usage ? usage.costUsd : null });
    }
  }
  /** The agent works on while Octave starts again without a connection. */
  const finishesAlone = async (discussionId: string) => {
    await until(isWorking);
    app.disconnect();
    await until(() => isAway(discussionId));
    app.reopen();
    await until(() => !isWorking());
    assert.equal(runOf(discussionId).status, "streaming");
    app.connect();
    await completed(discussionId);
  };
  const send = (text: string) => () => {
    app.discuss("talk");
    app.submit("talk", text, selection);
    return "talk";
  };

  try {
    if (test === "smoke") {
      await turn("reply", send("Reply with exactly OCTAVE_OK. Do not use any tools."), completed);
      assert.equal(replyOf("talk"), "OCTAVE_OK");
      console.log(`${provider} replied OCTAVE_OK.`);
      return;
    }
    if (test === "decision") {
      await turn("decision", send(decisionPrompt), async () => {
        await until(() => runOf("talk").status === "waiting");
        const requests = () => app.view().requests.filter(({ runId }) => runId === runOf("talk").id);
        // Never show unexpected words of an agent in the private terminal of the sign-in.
        assert.equal(requests()[0]!.detail, question);
        step = "a correction while the question waits";
        assert.ok(!app.steer("talk", correction).isQueued);
        // It may arrive there before the connection goes, and has to arrive once in any case.
        await wait(2000);
        assert.equal(requests()[0]!.status, "pending");
        app.disconnect();
        await until(() => isAway("talk"));
        step = "saving the offline answer";
        console.log("SSH disconnected. This choice affects only a sample label.");
        const decision = isRehearsal ? (provider === "claude" ? "deny" : "allow") : await ask(signal);
        const answer = { type: "request.answer", runId: runOf("talk").id, requestId: requests()[0]!.id, decision } as const;
        assert.equal(app.core().handle(answer).status, "accepted");
        app.reopen();
        assert.equal(app.core().handle(answer).status, "rejected");
        step = "delivering the saved answer after a restart";
        app.connect();
        await completed("talk");
        assert.equal(requests().length, 1);
        assert.match(replyOf("talk"), decision === "allow" ? /BLUE_OK.*TABS\W*$/s : /BLUE_DENIED.*TABS\W*$/s);
        assert.equal(app.view().entries.filter((entry) => entry.discussionId === "talk" && entry.role === "user").length, 2);
      });
      console.log("One question, one answer, and a correction that changed the running reply.");
      return;
    }

    const goal = hasFixedTest ? goals.fixedTest : goals.ownTest;
    if (hasFixedTest) console.log("Using a fixed test on save, because Claude Code cannot run commands in this container.");
    writeFileSync(join(app.repository, "double.py"), "def double(n): return n\n");
    writeFileSync(join(app.repository, ".gitignore"), "__pycache__/\n");
    writeFileSync(join(app.repository, "check.py"), `from double import double
from pathlib import Path
import secrets, time
assert Path("/.dockerenv").exists()
assert [double(n) for n in (-5, 0, 7)] == [-10, 0, 14]
time.sleep(2)
result = "PASS_" + secrets.token_hex(8)
Path("proof.txt").write_text(result)
print(result)
`);
    app.git("add", ".");
    app.git("-c", "user.name=Sample", "-c", "user.email=sample@example.invalid", "commit", "-qm", "double");
    const base = app.git("rev-parse", "HEAD");
    const worktrees = app.git("worktree", "list", "--porcelain");
    await turn("Brainstorm", send(`Write only the following goal to brief/brief.md as plain text, then reply BRIEF_OK. Do not implement it yet.\n${goal}`), finishesAlone);
    step = "the brief";
    const saved = app.view().briefs["talk"]!;
    assert.equal(saved.plan?.outcomes.length, 1);
    const brief = briefOf(saved, saved.plan.current);
    assert.equal(brief.goal.trim(), goal);
    const { discussions, projects } = app.view();
    const markdown = renderBrief({ discussion: discussions.find(({ id }) => id === "talk")!, projects, decisions: [], brief });
    assert.equal(app.core().handle({ type: "brief.approve", discussionId: "talk", revisionId: "approved", brief, markdown }).status, "accepted");
    app.core().handle({ type: "runner.prefer", projectId: fixtureIds.octave, mode: "implementation", runner: app.runner });
    const id = await turn("Implementation", () => {
      const launched = app.core().handle({ type: "implementation.launch", launchId: "delivery", repositoryId: app.repositoryId, baseRef: app.git("symbolic-ref", "HEAD"), base, selection,
        setupCommand: "test -f /.dockerenv && python3 --version", source: { type: "brief", revisionId: "approved" } });
      assert.equal(launched.status, "accepted");
      return launched.discussionId;
    }, async (discussionId) => {
      if (hasFixedTest) {
        await until(isWorking);
        const { branch } = app.view().implementations.find((one) => one.discussionId === discussionId)!;
        await agents.client().start({ id: "sample-test", session: branch!.slice("octave/".length), command: workerCheck });
      }
      await finishesAlone(discussionId);
    });
    step = "Review";
    app.reopen();
    const read = async (path: string) => {
      const detail = await app.core().review.read({ type: "review.file", discussionId: id, repositoryId: app.repositoryId, path });
      assert.ok("file" in detail && typeof detail.file === "object" && detail.file.current.type === "text");
      return detail.file.current.text;
    };
    assert.notEqual(await read("double.py"), "def double(n): return n\n");
    const proof = (await read("proof.txt")).trim();
    assert.match(proof, /^PASS_[a-f0-9]{16}$/);
    if (hasFixedTest) {
      const result = await agents.client().status("sample-test");
      assert.equal(result?.state, "completed");
      assert.equal(result.events.map(({ text }) => text).join("").trim(), proof);
    }
    assert.equal(replyOf(id).split(proof).length, 2);
    assert.equal(replyOf("talk").split("BRIEF_OK").length, 2);
    step = "the checkout on this Mac";
    assert.equal(app.git("status", "--porcelain"), "");
    assert.equal(app.git("rev-parse", "HEAD"), base);
    assert.equal(app.git("worktree", "list", "--porcelain"), worktrees);
    console.log("Brief, implementation, its test, work without a connection and Review passed.");
  } catch (error) {
    if (isRehearsal) throw new Error(`Stopped during ${step}: ${JSON.stringify(app.view().runs.map(({ status, failure }) => [status, failure]))} ${JSON.stringify(app.view().steers.map(({ status }) => status))} ${app.transcript("talk").join(" | ")}`, { cause: error });
    console.error(`Stopped during ${step}. Nothing is sent again.`);
    process.exitCode = 1;
  } finally {
    app.close();
    ledger?.close();
  }
}
