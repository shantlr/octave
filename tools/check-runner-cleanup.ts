import assert from "node:assert/strict";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ScriptedAgent } from "../packages/core/src/agent.ts";
import { Core } from "../packages/core/src/core.ts";
import type { RunnerPlace } from "../packages/core/src/runners/command.ts";
import { sshDiscussions } from "../packages/core/src/runners/ssh.ts";
import { sampleSelection } from "../packages/core/src/sample-catalog.ts";
import { fixtureIds, scenarios } from "../packages/core/src/scenarios.ts";
import { connect, sampleRepository, source } from "./runner-storage-fixture.ts";
import { withVps } from "./vps-fixture.ts";

// Storage folders, caches and cleanup through the core, as the desktop does it.

const day = 86_400_000;

/** Writes into the discussion or the checkout that it was started in, and waits when a message asks for it. */
const fakeCodex = `#!/usr/bin/python3
import json, pathlib, sys, time
if sys.argv[1] != "exec":
    json.loads(input())
    print(json.dumps({"id": 1, "result": {}}), flush=True)
    input(), input()
    print(json.dumps({"id": 2, "result": {"requiresOpenaiAuth": True, "account": {"type": "chatgpt", "planType": "plus"}}}), flush=True)
    sys.exit()
prompt = sys.stdin.read()
print(json.dumps(dict(type="thread.started", thread_id="private-" + pathlib.Path.cwd().name)), flush=True)
if prompt.endswith("Wait"):
    while not (pathlib.Path.home() / "go-on").exists():
        time.sleep(.1)
if "--skip-git-repo-check" in sys.argv:
    brief = pathlib.Path("brief/brief.md")
    if prompt.endswith("Follow"):
        reply = brief.read_text().strip() + " / " + str(sorted(str(p) for p in pathlib.Path("studio").rglob("*.html")))
    else:
        page = pathlib.Path("studio/sample/v1")
        page.mkdir(parents=True, exist_ok=True)
        (page / "index.html").write_text("<html><body>Sample</body></html>")
        (page / "design.json").write_text(json.dumps(dict(title="Sample page")))
        brief.parent.mkdir(exist_ok=True)
        brief.write_text("Keep the sample")
        reply = "saved"
else:
    with open("result.txt", "a") as result:
        result.write("ok\\n")
    reply = "done"
print(json.dumps(dict(type="item.completed", item=dict(type="agent_message", text=reply))), flush=True)
print(json.dumps(dict(type="turn.completed")), flush=True)
`;

await withVps(async ({ config, directory, admin }) => {
  const { clients, at, home, exists, list, run } = connect(config, admin);
  const { git, commit, repository } = sampleRepository(directory);
  admin("chown runner /data");
  assert.equal((await home.chooseStorage("/data/octave")).status, "accepted");
  const folder = (session: string) => "/data/octave/session-" + session;
  const isGone = (session: string) => !exists(folder(session)) && !exists("/data/octave/removed-" + session) &&
    !admin("grep -rl " + session + " /data/octave/repo-*/worktrees /data/octave/repo-*/refs/heads /data/octave/repo-*/packed-refs 2>/dev/null; true") &&
    !admin("ls /data/octave/repo-*/refs/heads/octave 2>/dev/null; true").includes(session);

  // The sandbox of an agent, its settings and its home stay as they are, so this runs beside the caches of the person.
  const seen: string[] = [];
  await run(home, "tools", `mkdir -p ~/.local/bin && cat > ~/.local/bin/codex <<'PY'\n${fakeCodex}PY\nchmod 700 ~/.local/bin/codex && npm --version && mkdir -p ~/.npm && echo mine > ~/.npm/mine`);
  const real = Date.now;
  /** Only the clock of the cleanup moves. */
  const cleanAfter = async (days: number) => {
    Date.now = () => real() + days * day;
    try {
      return await core.cleanUpStorage();
    } finally {
      Date.now = real;
    }
  };
  const runners = sshDiscussions(async (place: RunnerPlace) => {
    seen.push(place.session + " " + place.storage);
    return at(place.storage);
  }, async () => { throw new Error("No attachments here"); });
  const events: string[] = [];
  const open = () => Core.start({
    databasePath: join(directory, "core.sqlite"), implementationFolder: join(directory, "implementations"), projectsFolder: join(directory, "projects"),
    agent: new ScriptedAgent({ script: scenarios.empty.script }), scenario: { ...scenarios.empty, projects: scenarios["busy-workspace"].projects },
    record: (name, details) => void events.push(name + " " + (details?.reason ?? "")), onEvent() {},
    discussionRunners: { ...runners, pollMs: 80, retryMs: 300, prepare: (place, selection, prompt, origin) => runners.prepare(place, { ...selection, backendId: "codex" }, prompt, origin) },
  });
  let core = open();
  const reopen = () => {
    core.close();
    core = open();
  };
  const view = () => core.handle({ type: "workspace.get" });
  const item = (id: string) => view().implementations.find(one => one.discussionId === id)!;
  const sessionOf = (id: string) => item(id).branch!.slice("octave/".length);
  async function until(check: () => boolean, what: string) {
    for (let attempt = 0; attempt < 400; attempt++) {
      if (check()) return;
      await delay(80);
    }
    throw Error("Timed out: " + what + " " + JSON.stringify([view().implementations.map(one => [one.status, one.issue, one.completion, one.setup]), view().runs.map(one => [one.status, one.failure, one.outage]), events.slice(-12)]));
  }
  const accepted = (command: Parameters<Core["handle"]>[0]) => {
    const answer = core.handle(command) as { status?: string };
    assert.equal(answer.status, "accepted", JSON.stringify([command, answer]));
  };
  const answers = (id: string) => view().entries.filter(entry => entry.discussionId === id && entry.role === "agent").map(entry => entry.text);
  let messages = 0;
  const send = (discussionId: string, text: string) => {
    accepted({ type: "message.submit", submissionId: "message-" + ++messages, discussionId, text, selection: sampleSelection });
    return "message-" + messages;
  };
  const settled = (id: string, count: number) => until(() => view().runs.filter(one => one.discussionId === id && one.status === "completed").length === count, id);
  try {
    const projectId = fixtureIds.octave;
    await core.review.read({ type: "repository.inspect", path: repository });
    accepted({ type: "repositories.save", projectId, paths: [git("rev-parse", "--show-toplevel")] });
    const repositoryId = view().repositories.find(one => one.projectId === projectId)!.id;
    accepted({ type: "runner.add", name: "Fixture", host: "fixture" });
    const runner = view().runners![0]!.id;
    core.saveRunnerStorage(runner, "/data/octave");
    assert.equal(view().runners![0]!.storage, "/data/octave");
    git("branch", "delivery");
    await core.complete({ type: "delivery.save", repositoryId, delivery: { mode: "local", targetRef: "refs/heads/delivery", removesCheckout: true, method: "merge" } });
    const launch = (setupCommand: string | null, goal = "Improve the sample") => {
      const answer = core.handle({ type: "implementation.launch", launchId: "launch-" + ++messages, runner, repositoryId, baseRef: git("symbolic-ref", "HEAD"), base: commit, targetRef: "refs/heads/delivery",
        selection: sampleSelection, setupCommand, source: { type: "goal", goal, discussionId: null } });
      assert.equal(answer.status, "accepted", JSON.stringify(answer));
      return answer.discussionId;
    };

    accepted({ type: "discussion.create", projectId, discussionId: "talk", title: "Talk", runner });
    send("talk", "First");
    const first = launch("npm install --no-audit --no-fund && touch .env");
    const waiting = launch(null, "Wait");
    await settled("talk", 1);
    await settled(first, 1);
    const systemFolder = "/home/runner/.octave-runner";
    const sessionsOn = (path: string) => list(path).filter(name => /^(?:repo|session|brainstorm)-/.test(name));
    assert.deepEqual(sessionsOn(systemFolder).filter(name => !name.endsWith("-tools")), []);
    assert.equal(sessionsOn("/data/octave").filter(name => name.startsWith("session-")).length, 3);
    const records = (path: string) => Number(admin(`python3 -c "import sqlite3; print(sqlite3.connect('${path}/worker.sqlite').execute('SELECT count(*) FROM runs').fetchone()[0])"`));
    assert.equal(records(systemFolder), 1);

    // Caches
    assert.ok(exists("/data/octave/cache/npm/_cacache"));
    assert.deepEqual(list("/home/runner/.npm"), ["mine"]);
    const second = launch("npm install --offline --no-audit --no-fund");
    await settled(second, 1);
    assert.ok(exists(folder(sessionOf(second)) + "/node_modules/is-number/package.json"));
    assert.deepEqual(list("/home/runner/.npm"), ["mine"]);
    console.log("Sessions, run records and a reused package cache on the second disk passed.");

    // Another folder while an agent works
    const next = await home.chooseStorage("/data/next");
    assert.equal(next.status, "accepted");
    core.saveRunnerStorage(runner, "/data/next");
    reopen();
    const later = launch(null);
    await settled(later, 1);
    assert.ok(exists("/data/next/session-" + sessionOf(later)) && !exists(folder(sessionOf(later))));
    await run(home, "tools", "touch ~/go-on");
    await settled(waiting, 1);
    send(waiting, "Again");
    await settled(waiting, 2);
    assert.ok(exists(folder(sessionOf(waiting)) + "/result.txt"));
    send("talk", "Follow");
    await settled("talk", 2);
    assert.match(answers("talk").at(-1)!, /Keep the sample.*index\.html/);
    // An update of the worker finds everything as well.
    clients.clear();
    const updated = source + "\n# updated\n";
    const files = await core.review.read({ type: "review.files", discussionId: waiting, repositoryId });
    assert.ok("changes" in files && typeof files.changes === "object" && files.changes.files.some(file => file.path === "result.txt"));
    assert.equal((await at("/data/octave", updated).review(sessionOf(waiting))).head, commit);
    const places = new Map(seen.map(line => line.split(" ") as [string, string]));
    assert.deepEqual([sessionOf(first), sessionOf(waiting), sessionOf(later)].map(session => places.get(session)), ["/data/octave", "/data/octave", "/data/next"]);
    console.log("A changed setting, a restart and a worker update keep each session in its folder.");

    // Merged, with everything that Git ignores
    const merge = async (discussionId: string) => {
      const look = async () => {
        const answer = await core.complete({ type: "completion.look", discussionId });
        assert.ok("look" in answer && answer.look.status === "open", JSON.stringify(answer));
        return answer.look.preview;
      };
      const preview = await look();
      const token = preview.token ?? preview.uncommitted?.commitToken;
      assert.ok(token, JSON.stringify(preview.blocked));
      assert.equal((await core.complete({ type: "completion.merge", discussionId, operationId: "merge-" + discussionId, token, removesCheckout: true })).status, "merged");
    };
    const cleanup = (id: string) => item(id).completion?.cleanup;
    assert.ok(exists(folder(sessionOf(first)) + "/node_modules") && exists(folder(sessionOf(first)) + "/.env"));
    await merge(first);
    await until(() => cleanup(first)?.state === "removed", "merged worktree");
    assert.ok(isGone(sessionOf(first)));

    // The runner is away, and the Mac cleans up what is here.
    const offline = config + ".offline";
    const goOffline = () => renameSync(config, offline);
    const goOnline = () => renameSync(offline, config);
    const remoteRemove = at("/data/octave").delivery.bind(at("/data/octave"));
    at("/data/octave").delivery = async (session, request) => {
      if (request.operation === "remove" && !existsSync(offline)) goOffline();
      return remoteRemove(session, request);
    };
    const mine = view().discussions.find(one => one.homeProjectId === projectId && !one.runnerId)?.id ?? "local";
    if (mine === "local") accepted({ type: "discussion.create", projectId, discussionId: "local", title: "Local" });
    mkdirSync(join(directory, "projects", projectId, "discussions", mine, "workspace"), { recursive: true });
    writeFileSync(join(directory, "projects", projectId, "discussions", mine, "workspace", "note.txt"), "local");
    accepted({ type: "discussion.close", discussionId: mine });
    await merge(second);
    await until(() => cleanup(second)?.issue?.code === "runner-unreachable", "unreachable runner");
    const local = await cleanAfter(31);
    assert.ok(local.archives > 0);
    assert.ok(existsSync(join(directory, "projects", projectId, "archived", mine + ".zip")));
    reopen();
    assert.equal(cleanup(second)?.state, "pending");
    at("/data/octave").delivery = remoteRemove;
    goOnline();
    await until(() => cleanup(second)?.state === "removed", "cleanup after the runner is back");
    assert.ok(isGone(sessionOf(second)));
    console.log("Merged worktrees with ignored files, also after a lost connection and a restart, passed.");

    // Dropped, with work that is nowhere else
    const drop = (id: string, isDropped = true) => accepted({ type: "implementation.drop", implementationId: item(id).id, isDropped });
    drop(waiting);
    await cleanAfter(100);
    assert.ok(exists(folder(sessionOf(waiting))));
    accepted({ type: "discussion.close", discussionId: waiting });
    await cleanAfter(6.9);
    assert.ok(exists(folder(sessionOf(waiting))));
    accepted({ type: "cleanup.include-dropped", isIncluded: false });
    assert.equal((await cleanAfter(100)).deletedDropped, 0);
    accepted({ type: "cleanup.include-dropped", isIncluded: true });
    accepted({ type: "discussion.reopen", discussionId: waiting });
    assert.equal((await cleanAfter(100)).deletedDropped, 0);
    accepted({ type: "discussion.close", discussionId: waiting });
    drop(waiting, false);
    assert.equal((await cleanAfter(100)).deletedDropped, 0);
    assert.ok(exists(folder(sessionOf(waiting)) + "/result.txt"));
    drop(waiting);
    assert.equal((await cleanAfter(7.1)).deletedDropped, 1);
    assert.ok(isGone(sessionOf(waiting)));
    assert.equal(item(waiting).issue?.code, "discarded");
    assert.equal((await cleanAfter(7.1)).deletedDropped, 0);
    console.log("Dropped implementations with their waiting time, their switch and a way back passed.");

    // A discussion whose last turn was cut off before its files came to the Mac
    const talk = places.has("talk") ? "talk" : list("/data/octave").find(name => name.startsWith("brainstorm-"))!.slice("brainstorm-".length);
    accepted({ type: "discussion.close", discussionId: "talk" });
    accepted({ type: "cleanup.save", kind: "discussions", wait: "never" });
    await cleanAfter(1000);
    assert.ok(exists(folder(talk)));
    accepted({ type: "cleanup.save", kind: "discussions", wait: "30d" });
    const { name, color, agentOverride } = view().projects.find(one => one.id === projectId)!;
    accepted({ type: "project.update", projectId, name, color, agentOverride, cleanup: { discussions: "7d" } });
    await cleanAfter(6);
    assert.ok(exists(folder(talk)));
    await run(at("/data/octave"), talk, "cd ../brainstorm-" + talk + " && printf 'Written at the end' > brief/brief.md");
    await cleanAfter(8);
    await until(() => !exists(folder(talk)), "closed discussion");
    assert.equal(exists("/data/octave/brainstorm-" + talk), false);
    assert.equal(view().briefs["talk"]?.goal, "Written at the end");
    assert.ok(view().discussions.find(one => one.id === "talk")!.closedAt);
    await cleanAfter(8);
    assert.ok(existsSync(join(directory, "projects", projectId, "archived", "talk.zip")));
    // The branch moves on, and the discussion does not.
    writeFileSync(join(repository, "sample.txt"), "newer\n");
    git("commit", "-qam", "newer");
    accepted({ type: "discussion.reopen", discussionId: "talk" });
    send("talk", "Follow");
    await settled("talk", 3);
    assert.match(answers("talk").at(-1)!, /Written at the end.*index\.html/);
    assert.equal(admin(`git -c safe.directory='*' -C ${folder(talk)} rev-parse HEAD`), commit);
    assert.equal(view().briefs["talk"]?.goal, "Written at the end");
    accepted({ type: "discussion.close", discussionId: "talk" });
    await cleanAfter(8);
    await until(() => !exists(folder(talk)), "discussion that was closed again");
    assert.ok(exists("/data/octave/cache/npm/_cacache"));
    console.log("Closed discussions bring their files home, are deleted and come back.");
  } finally {
    core.close();
  }
}, "storage");
