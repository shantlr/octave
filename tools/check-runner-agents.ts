import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { withAttachments } from "@octave/contracts";
import { repositoryRoot } from "./launch.ts";
import { installedAdapter, startAdapter } from "../packages/agent-acp/src/adapter.ts";
import { discover } from "../packages/agent-acp/src/capabilities.ts";
import { providers } from "../packages/agent-acp/src/providers.ts";
import { threadId } from "../packages/agent-acp/test/steering/fake-codex.ts";
import { stuckCodex } from "../packages/agent-acp/test/steering/stand-in.ts";
import { runnerAgents, systemFolder, workerSource } from "./runner-agents.ts";
import { SshCommands } from "../packages/core/src/runners/ssh.ts";
import { octave, type Agents } from "./runner-octave.ts";
import { withVps, type Fixture } from "./vps-fixture.ts";

// Agents on a runner, from the core over SSH to the real adapters: messages while they work, lost connections, restarts of both
// sides, and what Octave installs and removes there. Without a name it runs every part, each in a container of its own.

/** The background processes of agents. */
const programs = ({ admin }: Fixture) => Number(admin("for one in /proc/[0-9]*/cmdline; do tr '\\0' ' ' < $one 2>/dev/null; echo; done | grep -cE 'mjs (supervise|execute) ' || true"));
const runsOn = ({ admin }: Fixture) => admin(`ls ${systemFolder}/agents 2>/dev/null | wc -l`).trim();

const parts: Record<string, () => Promise<void>> = {
  /** Another Node is installed, and stays as it is. */
  install: () => withVps(async (fixture) => {
    const { admin } = fixture;
    const before = admin("node --version; ls -la /usr/local/bin | md5sum");
    const agents = await runnerAgents(fixture, { isEmpty: true });
    admin(`rm -rf ${systemFolder}/node-* ${systemFolder}/adapters-*`);
    const app = await octave(fixture, agents);
    try {
      const failing = (runtime: Agents["runtime"], source = workerSource) => app.update({ runtime, source });
      const from = (place: string) => ({ ...agents.runtime, manifest: { ...agents.runtime.manifest, node: { ...agents.runtime.manifest.node, from: place } } });
      const refused = async (problem: string) => {
        app.submit("talk", "Hello");
        await app.until(() => app.lastRun("talk").status === "failed", problem);
        assert.equal(app.lastRun("talk").failure, "runner-setup");
        assert.equal(app.lastRun("talk").runnerSetup?.problem, problem, JSON.stringify(app.lastRun("talk").runnerSetup));
        return app.lastRun("talk").runnerSetup!.detail ?? "";
      };
      app.discuss("talk");
      // Nobody listens there, as without the internet.
      failing(from("http://127.0.0.1:9"));
      assert.match(await refused("no-download"), /nodejs\.org/);
      failing(agents.runtime, workerSource.replace("    library, release = platform.libc_ver()", '    library, release = "", ""'));
      await refused("unsupported");
      failing(agents.runtime, workerSource.replace("def install_node(wanted, arch, target):", 'def install_node(wanted, arch, target):\n    raise OSError(28, "No space left on device")'));
      await refused("full");
      // Node arrives, and then the connection to the packages is gone.
      failing(agents.runtime);
      agents.ssh("cat > ~/.npmrc", "registry=http://127.0.0.1:9\nfetch-retries=0\n");
      assert.match(await refused("no-download"), /npm/);
      assert.equal(agents.agents.claudes.length, 0);
      const node = admin(`stat -c %i ${systemFolder}/node-24*/bin/node`);
      agents.ssh("rm ~/.npmrc");
      app.reopen();
      const started = Date.now();
      app.submit("talk", "Hello again");
      await app.until(() => agents.agents.claudes.length > 0, "the installation", 300);
      const agent = await agents.agents.claude("Hello again");
      const seconds = Math.round((Date.now() - started) / 1000);
      agent.takes(await agent.message(1));
      agent.init();
      agent.says("Here.");
      agent.result(agent.received, 10);
      agent.idle();
      await app.until(() => app.lastRun("talk").status === "completed", "the first reply");
      // The second try went on with what was there.
      assert.equal(admin(`stat -c %i ${systemFolder}/node-24*/bin/node`), node);
      assert.equal(admin("node --version; ls -la /usr/local/bin | md5sum"), before);
      const { space } = agents.runtime.manifest;
      const bytes = (part: string) => Number(admin(`du -sb ${systemFolder}/${part} | cut -f1`));
      assert.ok(bytes("node-24*") >= space!.node && bytes("adapters-*") >= space!.adapters, "The space that Octave asks for is more than an installation takes");
      console.log(`Problems with the setup are named, and the next try installed the rest in ${seconds} s. The runner's own Node stayed. ${admin(`du -sh ${systemFolder} | cut -f1`).trim()} in use.`);
    } finally {
      app.close();
      await agents.close();
    }
  }, "old-node"),

  steering: () => withVps(async (fixture) => {
    const agents = await runnerAgents(fixture);
    const app = await octave(fixture, agents);
    try {
      app.discuss("talk");
      const work = app.implement("Improve the sample", "codex");
      const picture = app.file("screen 1.png", Buffer.from("picture"));
      app.submit("talk", "Plan it");
      const [claude, codex] = await Promise.all([agents.agents.claude("Plan it"), agents.agents.codex((text) => text.includes("Improve the sample"))]);
      // Brainstorm with Claude Code.
      const first = await claude.message(1);
      claude.takes(first);
      claude.init();
      claude.says("I will plan it.");
      claude.usesTool("t1");
      await app.until(() => app.transcript("talk").length === 2, "the text before");
      app.steer("talk", withAttachments("Use this picture", [picture]));
      const second = await claude.message(2);
      const path = second.text.match(/Attachment: "([^"]+)"/)![1]!;
      assert.equal(agents.ssh(`cat '${claude.folder}/${path}'`), "picture");
      assert.equal(app.view().steers.length, 1, "It arrived, and is not read yet");
      assert.equal(programs(fixture), 4);
      claude.toolEnds("t1");
      claude.folds(second);
      claude.says("With the picture.");
      claude.result([first, second], 100);
      claude.idle();
      await app.until(() => app.lastRun("talk").status === "completed", "the brainstorm");
      assert.deepEqual(app.transcript("talk").map((line) => line.split("\n")[0]), ["user: Plan it", "agent: I will plan it.", "user: Use this picture", "agent: With the picture."]);
      assert.equal(app.view().runs.filter((run) => run.discussionId === "talk").length, 1);
      // Implementation with Codex.
      const start = await codex.started(1);
      codex.records(start);
      codex.says(start.turnId, "Starting.");
      codex.runsCommand(start.turnId, "c1");
      await app.until(() => app.transcript(work).some((line) => line.includes("Starting.")), "the text before");
      app.steer(work, "Use tabs");
      const steer = await codex.steered(1);
      codex.commandEnds(start.turnId, "c1");
      codex.records(steer);
      codex.says(start.turnId, "With tabs.");
      codex.completes(start.turnId);
      await app.until(() => app.lastRun(work).status === "completed", "the implementation");
      assert.deepEqual(app.transcript(work).slice(-3), ["agent: Starting.", "user: Use tabs", "agent: With tabs."]);
      assert.equal(app.view().runs.filter((run) => run.discussionId === work).length, 1);
      // Stop.
      app.submit("talk", "Go on");
      const next = await agents.agents.claude("Go on");
      assert.equal(next.resumed, claude.sessionId);
      next.takes(await next.message(1));
      next.init();
      next.says("Going on.");
      next.usesTool("t2");
      await app.until(() => app.transcript("talk").at(-1) === "agent: Going on.", "the next reply");
      app.steer("talk", "Not this");
      await next.message(2);
      app.core().handle({ type: "run.cancel", runId: app.lastRun("talk").id });
      await next.interrupted();
      next.aborted([next.received[0]!], 10);
      next.idle();
      await app.until(() => app.lastRun("talk").status === "cancelled", "the stop");
      assert.deepEqual(app.view().steers.map(({ text, status }) => [text, status]), [["Not this", "returned"]]);
      for (const end = Date.now() + 15_000; runsOn(fixture) !== "0" && Date.now() < end; ) await delay(200);
      assert.equal(runsOn(fixture), "0", "Every journal is gone");
      assert.equal(programs(fixture), 0);
      console.log("Claude Code and Codex read messages while they work, with an attachment, in Brainstorm and Implementation. Stop returns one that waits.");
    } finally {
      app.close();
      await agents.close();
    }
  }),

  outages: () => withVps(async (fixture) => {
    const agents = await runnerAgents(fixture);
    const app = await octave(fixture, agents);
    const begins = async (discussionId: string, text: string) => {
      app.discuss(discussionId);
      app.submit(discussionId, text);
      const agent = await agents.agents.claude(text);
      const first = await agent.message(1);
      agent.takes(first);
      agent.init();
      agent.says("Working.");
      agent.usesTool("t1");
      await app.until(() => app.transcript(discussionId).length === 2, "the text before");
      return { agent, first };
    };
    try {
      // The connection goes while a message is under way, and Octave with it.
      const { agent, first } = await begins("lost", "Start");
      app.steer("lost", "Use tabs");
      const steer = await agent.message(2);
      app.disconnect();
      await app.until(() => app.lastRun("lost").outage?.state === "lost", "the outage");
      const late = app.steer("lost", "One more thing");
      assert.ok(late.isQueued, "A message waits here while the runner is away");
      app.reopen();
      agent.toolEnds("t1");
      agent.folds(steer);
      agent.says("With tabs.");
      // Longer than anything may take on this Mac, and Octave is not even there.
      const waiting: Record<"answer", string> = { answer: "" };
      // The connection of this Octave is gone, and the call waits on the runner.
      void agent.callTool("octave", "search_sessions", { query: "sample" }).then((answer) => (waiting.answer = JSON.stringify(answer)), (error: Error) => (waiting.answer = `Failed: ${error.message}`));
      app.close();
      await delay(5000);
      assert.ok(!waiting.answer, waiting.answer);
      app.reopen();
      app.connect();
      for (const end = Date.now() + 20_000; !waiting.answer && Date.now() < end; ) await delay(50);
      assert.ok(waiting.answer && !waiting.answer.startsWith("Failed") && !waiting.answer.includes('"isError":true'), waiting.answer);
      agent.result([first, steer], 100);
      agent.idle();
      await app.until(() => app.transcript("lost").includes("user: One more thing"), "the queue");
      assert.deepEqual(app.transcript("lost").slice(0, 4), ["user: Start", "agent: Working.", "user: Use tabs", "agent: With tabs."]);
      assert.equal(agent.received.length, 2);
      const follow = await agents.agents.claude("One more thing");
      follow.takes(await follow.message(1));
      follow.init();
      follow.result(follow.received, 10);
      follow.idle();
      await app.until(() => app.lastRun("lost").status === "completed", "the queued message");
      console.log("After a lost connection and a restart of Octave, each message was read once and a waiting tool got its answer.");

      // The machine starts again.
      const { agent: second } = await begins("restarted", "Begin");
      const session = app.view().discussions.find(({ id }) => id === "restarted")!;
      assert.ok(session);
      app.steer("restarted", "Use spaces");
      await second.message(2);
      const played = agents.agents.claudes.length;
      app.disconnect();
      fixture.restart();
      await agents.connect();
      app.connect();
      await app.until(() => app.lastRun("restarted").status === "interrupted", "the interruption");
      assert.deepEqual(app.view().steers.map(({ text, status }) => [text, status]), [["Use spaces", "uncertain"]]);
      await delay(1500);
      assert.ok(agents.agents.claudes.slice(played).every(({ received }) => received.length === 0));
      assert.equal(programs(fixture), 0, "Nothing starts by itself");
      console.log("After a restart of the runner, the run is interrupted, its unread message is unknown, and nothing starts twice.");
    } finally {
      app.close();
      await agents.close();
    }
  }),

  updates: () => withVps(async (fixture) => {
    const { admin } = fixture;
    const agents = await runnerAgents(fixture);
    const app = await octave(fixture, agents);
    try {
      app.discuss("talk");
      app.submit("talk", "Start");
      const agent = await agents.agents.claude("Start");
      const first = await agent.message(1);
      agent.takes(first);
      agent.init();
      agent.says("Working.");
      agent.usesTool("t1");
      await app.until(() => app.transcript("talk").length === 2, "the text before");
      const session = admin(`ls ${systemFolder} | grep '^session-'`).trim().slice("session-".length);
      // Octave is updated while the agent works. The other parts are far older than anything that may be removed.
      const files = { ...agents.runtime.files, runner: `${agents.runtime.files.runner}\n// updated\n` };
      const next = { manifest: { ...agents.runtime.manifest, runner: createHash("sha256").update(files.runner).digest("hex") }, files };
      admin(`touch -d '30 days ago' ${systemFolder}/runner-*.mjs && mkdir ${systemFolder}/node-1.0.0 && touch -d '30 days ago' ${systemFolder}/node-1.0.0`);
      app.update({ source: `${workerSource}\n# updated\n`, runtime: next });
      app.reopen();
      app.discuss("other");
      app.submit("other", "Another one", "codex");
      const other = await agents.agents.codex("Another one");
      const start = await other.started(1);
      other.records(start);
      other.completes(start.turnId);
      await app.until(() => app.lastRun("other").status === "completed", "the run after the update");
      assert.equal(admin(`ls ${systemFolder} | grep -c '^runner-.*mjs'`).trim(), "2", "The working agent keeps its program");
      assert.equal(admin(`ls ${systemFolder} | grep -c '^node-1.0.0' || true`).trim(), "0", "An unused version goes");
      // Its checkout stays as well.
      const client = agents.client();
      assert.equal(await client.discard(session, { kind: "brainstorm", expected: await client.brainstorm(session) || {} }), false);
      app.steer("talk", "Use tabs");
      const steer = await agent.message(2);
      agent.toolEnds("t1");
      agent.folds(steer);
      agent.says("With tabs.");
      agent.result([first, steer], 100);
      agent.idle();
      await app.until(() => app.lastRun("talk").status === "completed", "the run from before the update");
      assert.deepEqual(app.transcript("talk").slice(-2), ["user: Use tabs", "agent: With tabs."]);
      console.log("An update leaves a working agent its program and its checkout, and removes what nobody uses.");
    } finally {
      app.close();
      await agents.close();
    }
  }),
};

/** The storage folder changes while an agent works, and the sessions from before go on. */
parts["storage"] = () => withVps(async (fixture) => {
  const { admin } = fixture;
  const agents = await runnerAgents(fixture);
  const app = await octave(fixture, agents);
  const data = "/data/octave";
  const installed = (folder: string) => admin(`ls ${folder} | grep -E '^(node|adapters|runner)-.' | grep -v -e lock -e cache || true`).split("\n").filter(Boolean).length;
  const programsOf = () => admin("for one in /proc/[0-9]*/cmdline; do tr '\\0' ' ' < $one 2>/dev/null; echo; done | grep -E 'mjs execute ' || true");
  try {
    app.discuss("talk");
    app.submit("talk", "Start");
    const agent = await agents.agents.claude("Start");
    const first = await agent.message(1);
    agent.takes(first);
    agent.init();
    agent.says("Working.");
    agent.usesTool("t1");
    await app.until(() => app.transcript("talk").length === 2, "the text before");
    const session = admin(`ls ${systemFolder} | grep '^session-'`).trim();
    admin("chown runner /data");
    const chosen = await agents.client().chooseStorage(data);
    assert.equal(chosen.status, "accepted");
    app.core().saveRunnerStorage(app.runner, data);
    // Another session begins on the new disk.
    app.discuss("other");
    app.submit("other", "Another one", "codex");
    await app.until(() => agents.agents.codexes.length > 0, "the installation", 300);
    const other = await agents.agents.codex("Another one");
    const start = await other.started(1);
    other.records(start);
    assert.ok(programsOf().includes(`${data}/node-`) && programsOf().includes(`${systemFolder}/node-`));
    other.completes(start.turnId);
    await app.until(() => app.lastRun("other").status === "completed", "the run on the new disk");
    assert.deepEqual([installed(systemFolder), installed(data)], [3, 3], "The working agent keeps its programs");
    app.steer("talk", "Use tabs");
    const steer = await agent.message(2);
    agent.toolEnds("t1");
    agent.folds(steer);
    agent.says("With tabs.");
    agent.result([first, steer], 100);
    agent.idle();
    await app.until(() => app.lastRun("talk").status === "completed", "the run from before the change");
    for (const end = Date.now() + 30_000; installed(systemFolder) && Date.now() < end; ) await delay(200);
    assert.equal(installed(systemFolder), 0, "Its programs go as soon as it is done");
    // The same conversation, in the same checkout, with the programs of the new disk.
    app.submit("talk", "Go on");
    const next = await agents.agents.claude("Go on");
    assert.equal(next.resumed, agent.sessionId);
    assert.ok(next.folder.startsWith(`${systemFolder}/`), next.folder);
    assert.ok(programsOf().includes(`${data}/node-`) && !programsOf().includes(`${systemFolder}/node-`));
    next.takes(await next.message(1));
    next.init();
    next.result(next.received, 10);
    next.idle();
    await app.until(() => app.lastRun("talk").status === "completed", "the next message");
    assert.equal(admin(`ls ${systemFolder} | grep '^session-'`).trim(), session);
    assert.equal(installed(systemFolder), 0);
    // Without the disk, the session from before cannot begin either, and its message stays.
    admin(`mv ${data} /data/unmounted`);
    app.submit("talk", "Once more");
    await app.until(() => app.lastRun("talk").status === "failed", "the missing disk");
    assert.deepEqual(app.lastRun("talk").runnerSetup, { problem: "not-mounted", detail: data });
    assert.equal(app.transcript("talk").at(-1), "user: Once more");
    assert.equal(installed(systemFolder), 0);
    console.log("After a change of the disk, a working agent goes on, its programs go when it is done, and its session continues with those on the new disk.");
  } finally {
    app.close();
    await agents.close();
  }
}, "storage");

/** The real agents, with settings and a machine that do not suit them. Nobody is signed in, so no model hears anything. */
parts["refusals"] = () => withVps(async (fixture) => {
  const agents = await runnerAgents(fixture);
  const { runtime } = agents;
  const real: Pick<Agents, "client" | "runtime"> = { runtime, client: (more, source = workerSource) => new SshCommands("fixture", source, { config: fixture.config, runtime, ...more }) };
  // An invented account. The two providers stay in reach, because without them Octave waits for the connection instead.
  fixture.admin("for name in claude.ai console.anthropic.com platform.claude.com statsig.anthropic.com auth.openai.com api.openai.com ab.chatgpt.com; do echo 127.0.0.1 $name >> /etc/hosts; done");
  const later = Date.now() + 86_400_000;
  const token = [{ alg: "none" }, { exp: Math.floor(later / 1000), email: "sample@example.invalid", "https://api.openai.com/auth": { chatgpt_plan_type: "plus", chatgpt_account_id: "sample" } }, "sample"].map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".");
  agents.ssh("mkdir -p ~/.claude ~/.codex");
  agents.ssh("cat > ~/.claude/.credentials.json", JSON.stringify({ claudeAiOauth: { accessToken: "sample", refreshToken: "sample", expiresAt: later, scopes: ["user:inference", "user:profile"], subscriptionType: "pro" } }));
  agents.ssh("cat > ~/.codex/auth.json", JSON.stringify({ auth_mode: "chatgpt", OPENAI_API_KEY: null, tokens: { id_token: token, access_token: token, refresh_token: "sample", account_id: "sample" }, last_refresh: new Date().toISOString() }));
  const app = await octave(fixture, real);
  try {
    const fails = async (discussionId: string) => {
      await app.until(() => app.lastRun(discussionId)?.status === "failed", discussionId, 60);
      const { failure, startError } = app.lastRun(discussionId);
      return { failure, reason: startError?.reason ?? "" };
    };
    const talks = async (name: string, agent: "claude-code" | "codex") => {
      app.discuss(name);
      app.submit(name, "Hello", agent);
      return fails(name);
    };
    const sandbox = await fails(app.implement("Improve the sample", "claude-code"));
    fixture.admin("apt-get install -y --no-install-recommends bubblewrap socat ripgrep >/dev/null 2>&1");
    agents.ssh("echo '{ \"model\": ' > ~/.claude/settings.json && echo 'model = [' > ~/.codex/config.toml");
    const [claude, codex] = await Promise.all([talks("claude-settings", "claude-code"), talks("codex-settings", "codex")]);
    agents.ssh("rm ~/.claude/settings.json ~/.codex/config.toml");
    for (const { failure } of [sandbox, claude, codex]) assert.equal(failure, "start-failed");
    assert.match(sandbox.reason, /^Sandbox required but unavailable: .*bubblewrap/);
    assert.match(claude.reason, /invalid settings file ~\/\.claude\/settings\.json/);
    assert.match(codex.reason, /invalid configuration at ~\/\.codex\/config\.toml:1/);
    console.log("Claude Code and Codex say themselves that the sandbox is missing or a settings file is invalid.");
  } finally {
    app.close();
    await agents.close();
  }
});

/** What an older Octave left on the runner: its worker ran the program of the person once for each message. */
const olderCodex = `#!/usr/bin/python3
import json, pathlib, sys, time
if sys.argv[1] != "exec":
    json.loads(input())
    print(json.dumps({"id": 1, "result": {}}), flush=True)
    input(), input()
    print(json.dumps({"id": 2, "result": {"requiresOpenaiAuth": True, "account": {"type": "chatgpt", "planType": "plus"}}}), flush=True)
    sys.exit()
sys.stdin.read()
def say(**event):
    print(json.dumps(event), flush=True)
say(type="thread.started", thread_id="${threadId}")
say(type="item.completed", item=dict(type="agent_message", text="Still working."))
while not (pathlib.Path.home() / "go-on").exists():
    time.sleep(.1)
say(type="item.completed", item=dict(type="agent_message", text=" Done."))
say(type="turn.completed")
`;

parts["older"] = () => withVps(async (fixture) => {
  const agents = await runnerAgents(fixture);
  const app = await octave(fixture, agents);
  const older = execFileSync("git", ["show", "cb24eac663:packages/core/src/runners/worker.py"], { cwd: repositoryRoot, encoding: "utf8" });
  try {
    agents.ssh("cat > ~/.local/bin/codex", olderCodex);
    app.discuss("talk");
    app.disconnect();
    app.submit("talk", "Start", "codex");
    app.close();
    const db = new DatabaseSync(join(fixture.directory, "core.sqlite"));
    const { connection, session, conversation } = db.prepare("SELECT connection, session, session_id AS conversation FROM discussion_launches JOIN discussion_runners USING(discussion) JOIN runs ON connection_id=connection").get() as Record<string, string>;
    db.exec("UPDATE discussion_launches SET kind='worker', confirmed=1");
    db.close();
    const before = agents.client({}, older);
    const path = app.git("rev-parse", "--show-toplevel");
    await before.checkout(createHash("sha256").update(path).digest("hex"), session!, path, app.git("rev-parse", "HEAD"));
    await before.start({ id: connection!, session: session!, agent: "codex", brainstorm: true, prompt: "Start", conversation, resume: false } as unknown as Parameters<typeof before.start>[0]);
    app.connect();
    app.reopen();
    await app.until(() => app.transcript("talk").includes("agent: Still working."), "the older run");
    assert.ok(app.steer("talk", "Use tabs").isQueued, "It waits instead of being refused");
    await delay(500);
    assert.equal(app.lastRun("talk").status, "streaming");
    agents.ssh("touch ~/go-on");
    await app.until(() => agents.agents.codexes.length > 0, "the next run");
    const codex = await agents.agents.codex("Use tabs");
    // The conversation goes on in the shared program.
    assert.equal(codex.resumed, threadId);
    const start = await codex.started(1);
    codex.records(start);
    codex.says(start.turnId, "With tabs.");
    codex.completes(start.turnId);
    await app.until(() => app.lastRun("talk").status === "completed" && app.view().runs.length === 2, "the queued message");
    assert.deepEqual(app.transcript("talk"), ["user: Start", "agent: Still working. Done.", "user: Use tabs", "agent: With tabs."]);
    console.log("A run from before the update finishes, a message waits for it, and its session goes on.");
  } finally {
    app.close();
    await agents.close();
  }
});

/** The runner has the adapters of an Octave from before the patch. One agent works with them during the update. */
parts["patches"] = () => withVps(async (fixture) => {
  const { admin, config, directory } = fixture;
  const agents = await runnerAgents(fixture, { isEmpty: true });
  const { manifest, files } = agents.runtime;
  const before = {
    source: execFileSync("git", ["show", "9e3eb63086:packages/core/src/runners/worker.py"], { cwd: repositoryRoot, encoding: "utf8" }),
    runtime: { files, manifest: { ...manifest, adapters: createHash("sha256").update(files.lock).digest("hex") } },
  };
  const [old, patched] = [before.runtime, agents.runtime].map((runtime) => `${systemFolder}/adapters-${runtime.manifest.adapters}`) as [string, string];
  const script = installedAdapter(providers.codex.packageName, join(repositoryRoot, "packages/agent-acp/package.json")).args[0]!;
  const file = script.slice(script.lastIndexOf("/node_modules/") + 1);
  const node = `${systemFolder}/node-${manifest.node.version}/bin/node`;
  const digest = (path: string) => agents.ssh(`sha256sum '${path}'`).split(" ")[0];
  const onMac = createHash("sha256").update(readFileSync(script)).digest("hex");
  /** Asks what Codex offers, and says how long the adapter then needed to end. */
  const stopTime = async (adapters: string, program = agents.access.bridge) => {
    const env = { ...providers.codex.env, HOME: agents.access.home, OCTAVE_STEERING_SOCKET: agents.access.sockets.codex, CODEX_PATH: program };
    const adapter = startAdapter({
      command: "/usr/bin/ssh",
      args: ["-F", config, "-oBatchMode=yes", "-oClearAllForwardings=yes", "-T", "fixture", `cd ${dirname(agents.access.home)} && exec env ${Object.entries(env).map(([name, value]) => `${name}='${value}'`).join(" ")} ${node} '${adapters}/${file}'`],
    }, directory);
    const { stop } = adapter;
    let took = Number.NaN;
    adapter.stop = async () => {
      const at = performance.now();
      await stop();
      took = Math.round(performance.now() - at);
    };
    assert.equal((await discover(providers.codex, adapter, dirname(agents.access.home))).status, "available");
    return took;
  };
  // Older checks left these behind. Otherwise the older worker installs them.
  admin(`mkdir -p ${systemFolder}; for part in node-${manifest.node.version} ${old.split("/").at(-1)}; do test ! -d /runtime/$part || cp -a /runtime/$part ${systemFolder}/; done; chown -R runner ${systemFolder}`);
  const app = await octave(fixture, agents);
  const begins = async (discussionId: string, text: string) => {
    const { length } = agents.agents.codexes;
    app.submit(discussionId, text, "codex");
    await app.until(() => agents.agents.codexes.length > length, "the installation", 180);
    const codex = await agents.agents.codex(text);
    const start = await codex.started(1);
    codex.records(start);
    return { codex, start };
  };
  try {
    app.update(before);
    app.reopen();
    app.discuss("talk");
    const { codex, start } = await begins("talk", "Start");
    codex.says(start.turnId, "Working.");
    await app.until(() => app.transcript("talk").length === 2, "the text before");
    const unpatched = digest(`${old}/${file}`);
    assert.notEqual(unpatched, onMac);
    assert.equal(admin(`test -e ${patched} && echo yes || true`), "");

    app.update({ source: workerSource, runtime: agents.runtime });
    // The patch is damaged on its way into the installation, so the adapters must not get their name.
    app.discuss("other");
    app.update({ source: workerSource.replace('content = (place / file).read_bytes()', 'content = b"half"') });
    app.reopen();
    app.submit("other", "Too early", "codex");
    await app.until(() => app.lastRun("other").status === "failed", "the refused patch", 120);
    assert.deepEqual(app.lastRun("other").runnerSetup, { problem: "unsupported", detail: `The patch does not fit ${providers.codex.packageName}` });
    assert.equal(admin(`ls -d ${patched} ${systemFolder}/installing-* 2>/dev/null || true`), "", "Nothing half patched stays");
    app.update({ source: workerSource });
    app.reopen();
    const next = await begins("other", "Another one");
    next.codex.completes(next.start.turnId);
    await app.until(() => app.lastRun("other").status === "completed", "the run after the update");
    assert.equal(digest(`${patched}/${file}`), onMac, "The runner has the same adapter as this Mac");
    assert.equal(digest(`${old}/${file}`), unpatched, "The working agent keeps its adapters as they were");
    const slow = await stopTime(old);

    app.steer("talk", "Use tabs");
    const steer = await codex.steered(1);
    codex.records(steer);
    codex.says(start.turnId, "With tabs.");
    codex.completes(start.turnId);
    await app.until(() => app.lastRun("talk").status === "completed", "the run from before the update");
    assert.deepEqual(app.transcript("talk"), ["user: Start", "agent: Working.", "user: Use tabs", "agent: With tabs."]);
    for (const end = Date.now() + 30_000; admin(`test -e ${old} && echo yes || true`) && Date.now() < end; ) await delay(200);
    assert.equal(admin(`test -e ${old} && echo yes || true`), "", "Its adapters go as soon as it is done");

    const log = `${dirname(agents.access.home)}/log`;
    agents.ssh(`cat > ${dirname(log)}/stuck.mjs`, stuckCodex(`${dirname(log)}/bridge.ts`, log));
    agents.ssh(`cat > ${dirname(log)}/stuck && chmod 700 ${dirname(log)}/stuck`, `#!/bin/sh\nexec ${node} ${dirname(log)}/stuck.mjs "$@"\n`);
    const [fast, stuck] = [await stopTime(patched), await stopTime(patched, `${dirname(log)}/stuck`)];
    const times = `The adapter of Codex needed ${slow} ms to end before the update and ${fast} ms after it, and ${stuck} ms with a Codex that hangs.`;
    assert.ok(slow > 1900 && fast < 1500 && stuck > 1900 && stuck < 4500, times);
    const [pid, how] = agents.ssh(`cat ${log}`).trim().split("\n");
    assert.equal(how, "terminated");
    assert.equal(admin(`test -e /proc/${pid} && echo yes || true`), "");
    console.log(`A runner with unpatched adapters got the patched ones with its next message, and the agent that worked finished on the old ones. ${times}`);
  } finally {
    app.close();
    await agents.close();
  }
});

// Each part in a process of its own, because a played agent reaches the tools of its runner over a changed `fetch`.
const wanted = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(parts);
if (wanted.length === 1) await parts[wanted[0]!]!();
else {
  const codes = await Promise.all(wanted.map(async (name) => {
    const [code] = await once(spawn(process.execPath, [...process.execArgv, import.meta.filename, name], { stdio: "inherit" }), "close");
    if (code !== 0) console.error(`The part ${name} failed.`);
    return code;
  }));
  assert.ok(codes.every((code) => code === 0));
}
