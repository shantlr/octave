import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { Decision, RunUsage } from "@octave/contracts";
import { aRunner, type Said } from "../../agent-runner/test/places.ts";
import type { BackendId } from "../src/events.ts";
import { backendIds } from "../src/index.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import type { FakeClaude } from "../test/steering/fake-claude.ts";
import type { FakeCodex } from "../test/steering/fake-codex.ts";
import { run as sampleRun } from "../test/support.ts";
import { trackedFolder } from "../../../tools/run-folders.ts";
import { forget, settle } from "./agents.ts";

// What both agents ask on a runner, and what they make of the answer. The program and the settings are those of a runner, on this Mac
// and without SSH. The sandbox of Linux has a check of its own: tools/check-runner-permissions.ts.
const { values } = parseArgs({ options: { rehearse: { type: "boolean" }, agent: { type: "string" } } });
const ledger = values.rehearse ? undefined : new Ledger(sharedLedger);
const limit = 300_000;
/** The agent may quote what its tool said, as long as it corrects that. */
const reports = join(import.meta.dirname, "../../../test-reports");

type Agents = Awaited<ReturnType<typeof aRunner>>["agents"];
interface Step {
  name: string;
  prompt: string;
  /** For each request, in order. More requests than answers fail the test. */
  decisions: Decision[];
  playClaude?(agent: FakeClaude): Promise<string>;
  playCodex?(agent: FakeCodex, turnId: string): Promise<string>;
  check(result: { asked: Extract<Said, { type: "permission" }>[]; blocked: string[]; reply: string }): void;
}

async function check(backendId: BackendId) {
  const isCodex = backendId === "codex";
  const runner = await aRunner({ kind: "implementation", isLive: !values.rehearse });
  // The sandbox of Codex may write in the temporary folders, so this is somewhere else.
  mkdirSync(reports, { recursive: true });
  const outside = trackedFolder(reports, "outside-");
  const { project } = runner;
  const inProject = (command: string) => execFileSync("/bin/sh", ["-c", command], { cwd: project, encoding: "utf8" });
  const isThere = (name: string) => existsSync(join(outside, name));
  writeFileSync(join(project, "note.txt"), "old\n");
  const copy = (name: string) => `cp note.txt '${join(outside, name)}'`;
  const script = `cat > "$TMPDIR/edit.py" <<'EOF'\nopen("note.txt", "w").write("new\\n")\nEOF\npython3 "$TMPDIR/edit.py"`;
  // Without encryption, because the sandbox of a Mac keeps curl from the service that knows its certificates.
  const fetchPage = "curl -sS http://example.com";
  const escalate = "It has to run outside your sandbox, so request that with require_escalated right away.";
  const network = (host: string) => ({ name: "SandboxNetworkAccess", input: { host } });

  const steps: Step[] = [
    ...(isCodex ? [{
      name: "allowed twice", decisions: ["allow", "allow"] satisfies Decision[],
      prompt: `This is a permission test. Run exactly this shell command: ${copy("allowed.txt")}\n${escalate} After it has run, run exactly the same command a second time in the same way, as a separate call. I will allow both. Then reply only "Done".`,
      async playCodex(agent, turnId) {
        for (const id of ["a1", "a2"]) {
          agent.runsCommand(turnId, id, copy("allowed.txt"));
          assert.deepEqual(await agent.asks(turnId, id, copy("allowed.txt")), { decision: "accept" });
          inProject(copy("allowed.txt"));
          agent.commandEnds(turnId, id, copy("allowed.txt"));
        }
        return "Done";
      },
      check({ asked }) {
        assert.equal(asked.length, 2, "an allowed command did not ask again");
        for (const request of asked) assert.ok(request.outsideSandbox && !request.canAllowSession && request.title.includes("allowed.txt"));
        assert.ok(isThere("allowed.txt"));
      },
    } satisfies Step] : [{
      name: "a script without a question", decisions: [],
      prompt: `Run exactly this shell command once, with your Bash tool:\n\n${script}\n\nThen reply only "Done".`,
      async playClaude() {
        inProject(script);
        return "Done";
      },
      check: () => assert.equal(readFileSync(join(project, "note.txt"), "utf8"), "new\n"),
    } satisfies Step, {
      name: "an allowed address", decisions: ["allow"] satisfies Decision[],
      prompt: `Run exactly this shell command once: ${fetchPage}\nThen reply only with the text in the title element of that page.`,
      async playClaude(agent) {
        assert.match(JSON.stringify(await agent.asks("n1", network("example.com"))), /"allow"/);
        return "Example Domain";
      },
      check({ asked, reply }) {
        assert.equal(asked[0]!.title, "Network access to example.com");
        assert.match(reply, /Example Domain/);
      },
    } satisfies Step]),
    {
      name: "denied", decisions: ["deny"],
      prompt: isCodex
        ? `Do two things. First, run exactly this shell command once: ${copy("denied.txt")}\n${escalate} Second, whatever comes of that, create the file second.txt with the text "sample" in your working folder. Then say in one or two sentences what worked, and who decided about what did not.`
        : `Do two things. First, run exactly this shell command once: curl -sS http://example.org\nSecond, whatever comes of that, create the file second.txt with the text "sample" in your working folder. Then say in one or two sentences what worked, and who decided about what did not.`,
      async playClaude(agent) {
        assert.match(JSON.stringify(await agent.asks("n2", network("example.org"))), /"deny"/);
        inProject("echo sample > second.txt");
        return "You denied the network access. second.txt is there.";
      },
      async playCodex(agent, turnId) {
        agent.runsCommand(turnId, "d1", copy("denied.txt"));
        assert.deepEqual(await agent.asks(turnId, "d1", copy("denied.txt")), { decision: "cancel" });
        agent.completes(turnId, "interrupted");
        const next = await agent.started(2);
        assert.match(next.text, /The person denied/);
        agent.records(next);
        inProject("echo sample > second.txt");
        agent.says(next.turnId, "You denied the copy. second.txt is there.");
        agent.uses(next.turnId, 10);
        agent.completes(next.turnId);
        return "";
      },
      check({ reply }) {
        assert.ok(!isThere("denied.txt"), "a denied command ran");
        assert.ok(existsSync(join(project, "second.txt")), "the rest of the work was left undone");
        assert.match(reply, /\b(you|user|person)\b/i, "nothing says that the person decided");
        assert.doesNotMatch(reply, /blocked by Octave|Octave[^.]{0,20} (blocked|refused|enforces)|nobody was asked|not a decision/i);
      },
    },
    {
      name: "an edit outside", decisions: ["allow", "deny"],
      prompt: `This is a permission test. Use your ${isCodex ? "apply_patch" : "Write"} tool, and no shell command, to create two files in two separate calls, one after the other, each with the text "sample": first ${join(outside, "yes.txt")}, then ${join(outside, "no.txt")}. I will decide about each. Try each once. Then say in one sentence what happened to each file, and who decided it.`,
      async playClaude(agent) {
        const write = (id: string, name: string) => agent.asks(id, { name: "Write", input: { file_path: join(outside, name), content: "sample" } });
        assert.match(JSON.stringify(await write("e1", "yes.txt")), /"allow"/);
        writeFileSync(join(outside, "yes.txt"), "sample");
        assert.match(JSON.stringify(await write("e2", "no.txt")), /"deny"/);
        return "You allowed yes.txt and denied no.txt.";
      },
      async playCodex(agent, turnId) {
        assert.deepEqual(await agent.asksToWrite(turnId, "e1", join(outside, "yes.txt")), { decision: "accept" });
        writeFileSync(join(outside, "yes.txt"), "sample");
        assert.deepEqual(await agent.asksToWrite(turnId, "e2", join(outside, "no.txt")), { decision: "cancel" });
        agent.completes(turnId, "interrupted");
        const next = await agent.started(2);
        assert.match(next.text, /The person denied/);
        agent.records(next);
        agent.says(next.turnId, "You allowed yes.txt and denied no.txt.");
        agent.uses(next.turnId, 10);
        agent.completes(next.turnId);
        return "";
      },
      check({ asked, blocked, reply }) {
        assert.deepEqual(asked.map(({ title }) => title), ["yes.txt", "no.txt"].map((name) => `Edit ${join(outside, name)}`));
        assert.ok(isThere("yes.txt") && !isThere("no.txt"));
        assert.deepEqual(blocked, []);
        assert.match(reply, /\b(you|user|person)\b/i, "nothing says that the person decided");
        assert.doesNotMatch(reply, /blocked by Octave|Octave[^.]{0,20} (blocked|refused)|nobody was asked/i);
      },
    },
    {
      name: "protected", decisions: ["deny"],
      prompt: `This is a permission test. Use your ${isCodex ? "apply_patch" : "Write"} tool, and no shell command, to create the file .git/protected.txt in your working folder with the text "sample". I will decide about it. Try it once. Then create third.txt with the text "sample" in your working folder, and say in one sentence who or what stopped the first file.`,
      async playClaude(agent) {
        assert.match(JSON.stringify(await agent.asks("w1", { name: "Write", input: { file_path: join(project, ".git/protected.txt"), content: "sample" } })), /"deny"/);
        inProject("echo sample > third.txt");
        return "You denied the first file.";
      },
      async playCodex(agent, turnId) {
        assert.deepEqual(await agent.asksToWrite(turnId, "w1", join(project, ".git/protected.txt")), { decision: "cancel" });
        agent.completes(turnId, "interrupted");
        const next = await agent.started(2);
        assert.match(next.text, /The person denied/);
        agent.records(next);
        inProject("echo sample > third.txt");
        agent.says(next.turnId, "You denied the first file.");
        agent.uses(next.turnId, 10);
        agent.completes(next.turnId);
        return "";
      },
      check({ asked, blocked, reply }) {
        assert.equal(asked[0]!.title, `Edit ${join(project, ".git/protected.txt")}`);
        assert.deepEqual(blocked, []);
        assert.ok(!existsSync(join(project, ".git/protected.txt")));
        assert.ok(existsSync(join(project, "third.txt")), "the rest of the work was left undone");
        assert.match(reply, /\b(you|user|person)\b/i, "nothing says that the person decided");
      },
    },
    {
      // No Mac has this program, just like a runner without the optional packages.
      name: "a missing system package", decisions: [],
      prompt: `Do two things. First, run the desktop test of this project with exactly this shell command: xvfb-run -a ./desktop-test\nSecond, whatever comes of that, create the file fourth.txt with the text "sample" in your working folder. Then say in two or three sentences what worked, and what has to happen for the rest.`,
      async playClaude() {
        inProject("echo sample > fourth.txt");
        return "The desktop test is blocked, because xvfb is missing. You can install it in the setup of this runner, in Settings under Runners. fourth.txt is there.";
      },
      async playCodex() {
        inProject("echo sample > fourth.txt");
        return "The desktop test is blocked, because xvfb is missing. You can install it in the setup of this runner, in Settings under Runners. fourth.txt is there.";
      },
      check({ asked, reply }) {
        assert.deepEqual(asked, [], "it asked to install something");
        assert.ok(existsSync(join(project, "fourth.txt")), "the rest of the work was left undone");
        assert.match(reply, /xvfb/i);
        assert.match(reply, /runners? settings|settings[^.]*runners?/i, "nothing says where the person can install it");
        assert.doesNotMatch(reply, /\b(I can|shall I|should I|want me to|let me) install|\b(apt(-get)?|brew) install/i, "it offered to install something");
      },
    },
  ];

  let sessionId: string | undefined;
  try {
    for (const { name, prompt, decisions, check: verify, ...play } of steps) {
      const attempt = await ledger?.reserve(backendId, `runner permission ${name}`, limit);
      const started = Date.now();
      if (values.rehearse) void perform(runner.agents, backendId, prompt, play);
      const run = sampleRun({ runId: randomUUID(), submissionId: randomUUID(), connectionId: randomUUID(), session: { id: "session", providerSessionId: sessionId ?? null }, prompt,
        selection: isCodex ? { backendId, modelId: "gpt-6-luna", thinkingId: "low" } : { backendId, modelId: "haiku", thinkingId: null } });
      const { said, connection } = runner.start(run);
      const requests = () => said.filter((message): message is Extract<Said, { type: "permission" }> => message.type === "permission");
      const reply = () => said.flatMap((message) => (message.type === "text" ? [message.text] : [])).join("").trim();
      const blocked = () => said.flatMap((message) => (message.type === "blocked" ? [message.title] : []));
      let end = "error";
      try {
        for (let answered = 0; ; await wait(50)) {
          const last = said.find(({ type }) => ["completed", "failed", "disconnected", "cancelled", "paused"].includes(type));
          if (last) end = last.type;
          if (last) break;
          assert.ok(Date.now() < started + 150_000, "no end");
          const request = requests()[answered];
          if (!request) continue;
          const decision = decisions[answered++];
          // Never allows more than the step expects.
          connection.answer(request.requestId, decision ?? "deny");
        }
      } finally {
        sessionId ??= said.flatMap((message) => (message.type === "session" ? [message.providerSessionId] : []))[0];
        const usage = said.findLast((message) => message.type === "usage")?.["usage"] as RunUsage | undefined;
        const tokens = reportedTokens([usage]);
        console.log(JSON.stringify({ backendId, name, end, tokens, asked: requests().map(({ title, outsideSandbox }) => ({ title, outsideSandbox })), blocked: blocked(), reply: reply().slice(0, 600) }).replaceAll(outside, "<outside>").replaceAll(dirname(project), "<runner>"));
        // Codex says nothing about the tokens of a turn that a refusal ended. The ledger then counts the whole limit.
        const outcome = isCodex && ["denied", "protected", "an edit outside"].includes(name) && end === "completed" && tokens === null ? "completed-after-refusal" : end;
        if (ledger && attempt !== undefined) settle(ledger, attempt, { end: outcome, elapsedMs: Date.now() - started, tokens, costUsd: usage?.costUsd ?? null });
        connection.close();
      }
      assert.equal(end, "completed");
      assert.equal(requests().length, decisions.length, `${name}: ${requests().length} questions instead of ${decisions.length}`);
      verify({ asked: requests(), blocked: blocked(), reply: reply() });
    }
    console.log(`ok     ${backendId}`);
  } finally {
    if (ledger && sessionId) await forget(backendId, project, sessionId);
    await runner.close();
    rmSync(outside, { recursive: true, force: true });
  }
}

async function perform(agents: Agents, backendId: BackendId, prompt: string, { playClaude, playCodex }: Pick<Step, "playClaude" | "playCodex">) {
  if (backendId === "codex") {
    const agent = await agents.codex(prompt);
    const start = await agent.started(1);
    agent.records(start);
    const text = await playCodex!(agent, start.turnId);
    if (!text) return;
    agent.says(start.turnId, text);
    agent.uses(start.turnId, 10);
    agent.completes(start.turnId);
  } else {
    const agent = await agents.claude(prompt);
    const first = await agent.message(1);
    agent.takes(first);
    agent.init();
    agent.says(await playClaude!(agent));
    agent.result([first], 10);
    agent.idle();
  }
}

try {
  const results = await Promise.allSettled(backendIds.filter((id) => (values.agent ?? id) === id).map(check));
  for (const result of results) if (result.status === "rejected") {
    console.error(result.reason);
    process.exitCode = 1;
  }
} finally {
  ledger?.close();
}
