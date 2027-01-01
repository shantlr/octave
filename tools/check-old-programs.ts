import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import type { OldProgram } from "@octave/contracts";
import { SshCommands, type SshOptions } from "../packages/core/src/runners/ssh.ts";
import { builtRuntime, runnerAgents, systemFolder as home, workerSource } from "./runner-agents.ts";
import { octave } from "./runner-octave.ts";
import { withVps, type Fixture } from "./vps-fixture.ts";

// When the old programs of Octave leave a runner, and what keeps them. `login` has programs that only look like those of Octave, and
// somebody who is logged in. `agents` runs the real program of Octave above played agents.
const data = "/data/octave";

/** Somebody works on the runner in a terminal. */
function terminal({ config }: Fixture) {
  const child = spawn("/usr/bin/ssh", ["-F", config, "-oBatchMode=yes", "-oControlPath=none", "-tt", "fixture"], { stdio: ["pipe", "pipe", "ignore"] });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (text: string) => (output += text));
  let count = 0;
  return {
    /** Resolves once the shell has taken the command. */
    async type(command: string) {
      const mark = `typed-${++count}`;
      child.stdin.write(`${command}\necho ${mark.replace("-", "''-")}\n`);
      for (const end = Date.now() + 10_000; !output.includes(mark); await delay(30)) assert.ok(Date.now() < end, output);
    },
    close: () => child.kill(),
  };
}

const looks = (left: OldProgram[] | undefined) => (left ?? []).map(({ name, folder, reason }) => [`${folder}/${name}`, reason]);

const login = () => withVps(async (fixture) => {
  const { config, directory, admin } = fixture;
  const runtime = await builtRuntime(directory);
  const client = (options: SshOptions = {}, source = workerSource) => new SshCommands("fixture", source, { config, runtime, programs: data, ...options });
  const asRunner = (command: string) => admin(`su runner -c '${command.replaceAll("'", `'\\''`)}'`);
  const exists = (path: string) => admin(`test -e '${path}' && echo yes || echo no`) === "yes";
  /** Both only wait. One is a program, and the other one a script, as npm installs them. */
  const install = () => asRunner(`cd ${home} && mkdir -p cli-claude/bin cli-codex/bin && cp /bin/sleep cli-claude/bin/claude && printf '#!/bin/sh\\ntest "$1" = --version || while :; do sleep 1; done\\n' > cli-codex/bin/codex && chmod 700 cli-codex/bin/codex`);
  const left = async (options?: SshOptions) => (await client(options).storage(data)).oldPrograms;
  admin("chown runner /data");
  assert.equal((await client({ programs: null }).chooseStorage(data)).status, "accepted");
  asRunner(`mkdir -p ~/.local/bin && cp /bin/sleep ~/.local/bin/claude && mkdir -p ${home}/session-sample && echo mine > ${home}/session-sample/file`);

  const person = terminal(fixture);
  await person.type("cd /tmp");
  try {
    install();
    assert.deepEqual(looks(await left()), [[`${home}/cli-claude`, "next-start"], [`${home}/cli-codex`, "next-start"]]);
    // The strict look of a checkout still counts the login.
    assert.match(admin(`su runner -c "python3 - ${home}/session-sample" <<'END'\nimport sys\nsource = open([str(p) for p in __import__('pathlib').Path('${home}').glob('*.py')][0]).read()\n__file__ = '${home}/worker.py'\nexec(source[:source.index('\\narguments = ')])\ntry: print(unused(Path(sys.argv[1])))\nexcept ProcessInspectionDenied: print('denied')\nEND`), /denied/);
    assert.deepEqual(await client().tidy(), []);
    for (const name of ["cli-claude/bin/claude", "cli-codex/bin/codex"]) assert.deepEqual([exists(`${home}/${name}`), exists(`${data}/${name}`)], [false, true], name);
    console.log("With a login open, the old copies go once the new ones work.");

    // Started by hand, by their path or from inside the folder.
    install();
    await person.type(`${home}/cli-claude/bin/claude 300 &`);
    await person.type(`(cd ${home}/cli-codex && exec ./bin/codex) > /dev/null &`);
    assert.deepEqual(await client().tidy(), ["process"]);
    const used = await left();
    assert.deepEqual(looks(used), [[`${home}/cli-claude`, "process"], [`${home}/cli-codex`, "process"]]);
    assert.match(used![0]!.detail!, /^claude \(\d+\)$/);
    assert.ok(used![0]!.size > 10_000);
    await person.type("kill %1 && wait %1");
    assert.deepEqual(await client().tidy(), ["process"]);
    assert.deepEqual(looks(await left()), [[`${home}/cli-codex`, "process"]]);
    await person.type("kill %2; wait %2");
    assert.deepEqual(await client().tidy(), []);
    assert.deepEqual(await left(), []);
    console.log("One that somebody runs stays until it ends.");

    // Codex hides itself like this.
    install();
    await person.type(`python3 -c 'import ctypes, time; ctypes.CDLL(None).prctl(4, 0); time.sleep(300)' &`);
    await delay(300);
    assert.deepEqual(await client().tidy(), ["hidden"]);
    assert.match((await left())![0]!.detail!, /^python3 \(\d+\)$/);
    // Who only calls itself like a login is none.
    await person.type(`python3 -c 'import ctypes, time; ctypes.CDLL(None).prctl(15, b"sshd"); ctypes.CDLL(None).prctl(4, 0); time.sleep(300)' &`);
    await person.type("kill %1; wait %1");
    await delay(300);
    assert.deepEqual(await client().tidy(), ["hidden"]);
    await person.type("kill %2; wait %2");
    assert.deepEqual(await client().tidy(), []);
    console.log("A process that hides what it uses keeps them, and is named.");

    // What fails is said, and does not stop the other one.
    install();
    admin(`rm -r ${data}/cli-claude ${data}/cli-codex; printf '#!/bin/sh\\necho broken error >&2; exit 1\\n' > ${home}/cli-claude/bin/claude; mkdir ${home}/cli-codex/foreign && touch ${home}/cli-codex/foreign/file`);
    assert.deepEqual(await client().tidy(), ["copy", "delete"]);
    const failed = await left();
    assert.deepEqual(looks(failed), [[`${home}/cli-claude`, "copy"], [`${home}/cli-codex`, "delete"]]);
    assert.deepEqual(failed!.map(({ detail }) => detail), ["The copy does not run: broken error", "Permission denied"]);
    assert.ok(exists(`${data}/cli-codex/bin/codex`));
    admin(`cp /bin/sleep ${home}/cli-claude/bin/claude; rm -r ${home}/removing-cli-codex/foreign`);
    // A damaged copy is no reason to delete the one that works.
    asRunner(`mkdir -p ${data}/cli-claude/bin && printf broken > ${data}/cli-claude/bin/claude`);
    assert.deepEqual(await client().tidy(), []);
    assert.deepEqual(await left(), []);
    assert.match(asRunner(`${data}/cli-claude/bin/claude --version`), /sleep/);
    assert.equal(admin(`ls ${home}/program-problems`), "");
    asRunner(`mkdir -p /small/octave && touch /small/octave/worker.sqlite && head -c 60000000 /dev/zero > ${data}/cli-claude/large`);
    assert.deepEqual(await client({ programs: "/small/octave" }).tidy(), ["copy"]);
    assert.match((await left({ programs: "/small/octave" }))!.find(({ name }) => name === "cli-claude")!.detail!, /^\/small\/octave has \d+ MB free and needs about \d+ MB$/);
    assert.ok(exists(`${data}/cli-claude/bin/claude`));
    console.log("A failed copy and a failed deletion are named, and go on by themselves later.");
    assert.ok(exists("/home/runner/.local/bin/claude") && exists(`${home}/session-sample/file`));
  } finally {
    person.close();
  }
}, "storage");

const agents = () => withVps(async (fixture) => {
  const { admin } = fixture;
  const all = await runnerAgents(fixture);
  const app = await octave(fixture, all);
  const installed = (folder: string) => admin(`ls ${folder} | grep -E '^(node|adapters|runner)-.' | grep -v -e lock -e cache || true`).split("\n").filter(Boolean).length;
  const records = () => Number(admin(`ls ${home}/agents 2>/dev/null | wc -l`));
  const next = all.client({ programs: data });
  const starts = async (discussionId: string, text: string) => {
    app.submit(discussionId, text);
    const agent = await all.agents.claude(text);
    const first = await agent.message(1);
    agent.takes(first);
    agent.init();
    agent.says("Working.");
    agent.usesTool("t1");
    await app.until(() => app.transcript(discussionId).at(-1) === "agent: Working.", "the text before");
    return { agent, ends(text: string) {
      agent.toolEnds("t1");
      agent.says(text);
      agent.result([first], 10);
      agent.idle();
    } };
  };
  const person = terminal(fixture);
  await person.type("cd /tmp");
  try {
    admin("chown runner /data");
    assert.equal((await all.client().chooseStorage(data)).status, "accepted");
    for (const id of ["ends", "cut", "stays"]) app.discuss(id);
    const [ends, , stays] = [await starts("ends", "First"), await starts("cut", "Second"), await starts("stays", "Third")];
    app.close();

    // Octave is closed, and another one brings the programs to the new disk.
    await next.prepareAgent("fixture");
    assert.deepEqual([installed(home), installed(data)], [3, 3]);
    ends.ends("The result.");
    // Its supervisor would give up when the record is away before it has written the end.
    const done = () => Number(admin(`python3 -c "import glob, sqlite3; print(sum(sqlite3.connect(name).execute('SELECT done FROM state').fetchone()[0] for name in glob.glob('${home}/agents/*/run.db')))"`));
    for (const end = Date.now() + 20_000; done() < 1; await delay(100)) assert.ok(Date.now() < end, "The first agent did not end");
    assert.deepEqual(await next.tidy(), ["agent"]);
    assert.ok((await next.storage(data)).oldPrograms!.every(({ reason, size }) => reason === "agent" && size > 0));
    // The disk with the records cannot be reached, and its agents go on. They end when the record itself is moved, so only the
    // notes lead nowhere here. In the end that is like a folder that was deleted.
    assert.equal(records(), 3);
    admin(`sed -i 's#"storage": "[^"]*"#"storage": "/mnt/gone/octave"#' ${home}/uses/*`);
    assert.deepEqual(await next.tidy(), ["agent"]);
    assert.equal(installed(home), 3);
    assert.equal(Number(admin(`grep -l /mnt/gone ${home}/uses/* | wc -l`)), 3);
    // One loses its processes. The last one stops afterwards.
    const processes = (word: string) => admin(`for one in $(grep -l -a '${word}' /proc/[0-9]*/cmdline 2>/dev/null); do dirname $one | xargs basename; done || true`).split("\n").filter(Boolean);
    const journals = admin(`ls -d ${home}/agents/*`).split("\n");
    const journalOf = (text: string) => journals.find((folder) => admin(`grep -c -a '${text}' ${folder}/run.db ${folder}/run.db-wal 2>/dev/null | grep -v ':0' || true`))!;
    const folder = journalOf("Second");
    admin(`kill -9 ${processes(folder).join(" ")} 2>/dev/null || true`);
    stays.ends("Also done.");
    for (const end = Date.now() + 20_000; installed(home) && Date.now() < end; await delay(300)) await next.tidy();
    assert.equal(installed(home), 0, JSON.stringify((await next.storage(data)).oldPrograms));
    assert.equal(admin(`ls ${home}/uses`), "");
    assert.equal(records(), 3, "Nothing is lost");
    console.log("With Octave closed, a working agent keeps its programs, and they go when all are done. The records stay.");

    app.reopen();
    app.core().saveRunnerStorage(app.runner, data);
    await app.until(() => app.lastRun("ends").status === "completed" && app.lastRun("stays").status === "completed", "what ended meanwhile");
    for (const [id, text] of [["ends", "The result."], ["stays", "Also done."]] as const) assert.ok(app.transcript(id).at(-1)!.endsWith(text), JSON.stringify(app.transcript(id)));
    // The one without processes goes on or is settled, now with the programs of the new disk.
    const isLive = () => ["streaming", "waiting", "stopping"].includes(app.lastRun("cut").status);
    await app.until(() => !isLive() || all.agents.claudes.length > 3, "the one that was cut off");
    assert.equal(installed(home), 0);
    if (isLive()) app.core().handle({ type: "run.cancel", runId: app.lastRun("cut").id });
    await app.until(() => !isLive(), "its end");
    console.log(`The results are read with the new programs. The one that lost its processes is ${app.lastRun("cut").status}.`);

    // A session is closed, and opened again.
    for (const discussionId of ["ends", "cut"]) assert.equal(app.core().handle({ type: "discussion.close", discussionId }).status, "accepted");
    for (const end = Date.now() + 20_000; records() && Date.now() < end; ) await delay(200);
    assert.equal(records(), 0);
    assert.equal(app.core().handle({ type: "discussion.reopen", discussionId: "ends" }).status, "accepted");
    const again = await starts("ends", "Go on");
    assert.equal(again.agent.resumed, ends.agent.sessionId);
    again.ends("Still here.");
    await app.until(() => app.lastRun("ends").status === "completed", "the session that was opened again");
    assert.equal(installed(home), 0);
    console.log("A closed session leaves nothing, and goes on after it was opened again.");
  } catch (error) {
    console.error(admin(`tail -n 12 ${home}/agents/*/log 2>/dev/null; ls ${home} ${home}/agents/* || true`));
    throw error;
  } finally {
    person.close();
    app.close();
    await all.close();
  }
}, "storage");

const parts: Record<string, () => Promise<void>> = { login, agents };
const wanted = process.argv.slice(2);
const results = await Promise.allSettled((wanted.length ? wanted : Object.keys(parts)).map((name) => parts[name]!()));
for (const result of results) if (result.status === "rejected") console.error(result.reason);
process.exitCode = results.some(({ status }) => status === "rejected") ? 1 : 0;
