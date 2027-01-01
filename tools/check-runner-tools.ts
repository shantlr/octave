import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { ProjectTools, ToolProblem } from "@octave/contracts";
import { SshCommands, type SshOptions } from "../packages/core/src/runners/ssh.ts";
import { repositoryRoot } from "./launch.ts";
import { builtRuntime, systemFolder as home, workerSource } from "./runner-agents.ts";
import { octave } from "./runner-octave.ts";
import { scriptedRunner, type Use } from "./scripted-model.ts";
import { withVps, type Fixture } from "./vps-fixture.ts";

// The Node and the package manager that a repository asks for, on a machine with Node 18 and without pnpm. mise and everything that it
// installs are real. `agents` has the real Claude Code and the real Codex above a scripted model, and `octave` this repository.
const seen = "node --version; pnpm --version; command -v node pnpm";
/** The profile and the mise of the person ask for something else, and so does the machine. */
const machine = String.raw`
mv /usr/local/bin/node /usr/local/bin/node-original 2>/dev/null
printf '#!/bin/sh\necho v18.20.4\n' > /usr/local/bin/node && chmod 755 /usr/local/bin/node
su runner -c 'cd ~ && mkdir -p own/bin .config/mise && printf "#!/bin/sh\necho v16.0.0\n" > own/bin/node && chmod 755 own/bin/node
printf "[tools]\nnode = \"16\"\n" > .config/mise/config.toml && printf "nodejs 14.0.0\n" > .tool-versions
printf "export PATH=\"\$HOME/own/bin:\$PATH\" OWN_SETTING=kept\n" > .profile && { echo "case \$- in *i*) ;; *) return ;; esac"; cat .profile; } > .bashrc'`;
/** Everything of the person, with its content. */
const own = ({ admin }: Fixture) => admin("cd /home/runner && find . -path ./.octave-runner -prune -o -path ./.ssh -prune -o -type f -print | sort | xargs sha256sum; ls -A | grep -v octave-runner");
const pinned = { ".node-version": "22.23.2\n", "package.json": '{"packageManager":"pnpm@11.25.0"}' };

async function machineWith(fixture: Fixture) {
  fixture.admin(machine);
  const runtime = await builtRuntime(fixture.directory);
  const client = (options: SshOptions = {}, source = workerSource) => new SshCommands("fixture", source, { config: fixture.config, runtime, ...options });
  let count = 0;
  /** A checkout with these files. */
  const session = async (files: Record<string, string>, options: SshOptions = {}) => {
    const id = `work-${++count}`;
    const folder = join(fixture.directory, id);
    mkdirSync(folder);
    for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Sample", "-c", "user.email=sample@example.invalid", ...args], { cwd: folder, encoding: "utf8" }).trim();
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "root", "--allow-empty");
    await client(options).checkout(id, id, folder, git("rev-parse", "HEAD"), true);
    return id;
  };
  /** As its setup command sees it. */
  const sees = async (id: string, options: SshOptions = {}, command = seen) => {
    const run = `setup-${++count}`;
    await client(options).start({ id: run, session: id, command, setup: true });
    for (const end = Date.now() + 60_000; Date.now() < end; await delay(100)) {
      const status = await client(options).status(run);
      if (status && status.state !== "running") return status.events.map(({ text }) => text).join("").trim().split("\n");
    }
    throw new Error("The command did not end");
  };
  return { ...fixture, runtime, client, session, sees };
}

const installed = (answer: ProjectTools | { failed: ToolProblem[] }) => {
  assert.ok("tools" in answer, JSON.stringify(answer));
  return answer.tools.map(({ name, version, source }) => `${name} ${version} ${source}`);
};
const failed = (answer: ProjectTools | { failed: ToolProblem[] }) => {
  assert.ok("failed" in answer, JSON.stringify(answer));
  return answer.failed.map(({ name, version, problem, detail }) => ({ name, version, problem, detail }));
};

const first = (arch?: "x64" | "arm64") => () => withVps(async (fixture) => {
  const { client, session, sees } = await machineWith(fixture);
  const before = own(fixture);
  const id = await session(pinned);
  const started = Date.now();
  assert.deepEqual(installed(await client().prepareTools(id, [])), ["node 22.23.2 .node-version", "pnpm 11.25.0 package.json"]);
  const seconds = Math.round((Date.now() - started) / 1000);
  assert.deepEqual((await sees(id)).slice(0, 2), ["v22.23.2", "11.25.0"]);
  assert.equal(own(fixture), before);
  console.log(`${arch}: Node 22.23.2 and pnpm 11.25.0 were there after ${seconds} s, on a machine with Node 18 and without pnpm. What the person has there did not change.`);
}, "storage", arch);

const installs = () => withVps(async (fixture) => {
  const { admin, client, session, sees, runtime } = await machineWith(fixture);
  const before = own(fixture);
  const none = await session({ "package.json": '{"engines":{"node":"20"},"volta":{"node":"20.0.0"}}' });
  assert.deepEqual(await client().prepareTools(none, []), { tools: [], skipped: [], machineNode: "18.20.4" });
  assert.equal(admin(`ls ${home} | grep -c '^tools$' || true`), "0");
  console.log("A repository without versions keeps the tools of the machine, and nothing is downloaded.");

  // Interrupted in the middle of an installation, with everything that belongs to it.
  const [one, two, other] = [await session(pinned), await session(pinned), await session({ ".nvmrc": "20.11.0\n", "package.json": '{"packageManager":"yarn@4.5.0"}' })];
  const interrupted = workerSource.replace("raise install_problem(result", "pass\n        os._exit(1)\n        (result");
  assert.notEqual(interrupted, workerSource);
  await assert.rejects(client({}, interrupted).prepareTools(one, []));
  assert.equal(admin(`ls ${home}/tools/ready`), "");
  const answers = await Promise.all([one, two, other].map((id) => client().prepareTools(id, [])));
  assert.deepEqual(answers.map(installed), [["node 22.23.2 .node-version", "pnpm 11.25.0 package.json"], ["node 22.23.2 .node-version", "pnpm 11.25.0 package.json"], ["node 20.11.0 .nvmrc", "yarn 4.5.0 package.json"]]);
  const views = await Promise.all([sees(one), sees(two), sees(other, {}, "node --version; yarn --version")]);
  assert.deepEqual(views.map((lines) => lines.slice(0, 2)), [["v22.23.2", "11.25.0"], ["v22.23.2", "11.25.0"], ["v20.11.0", "4.5.0"]]);
  assert.deepEqual(views[0]!.slice(2), views[1]!.slice(2));
  assert.equal(admin(`ls ${home}/tools/downloads 2>/dev/null | wc -l`), "0");
  console.log("Three sessions at once, after an interruption: two share one copy, and the third has its own versions.");

  const folder = `${home}/session-${one}`;
  admin(`echo 24.0.0 > ${folder}/.node-version && echo changed > ${folder}/work.txt && chown runner ${folder}/work.txt`);
  assert.deepEqual(installed(await client().prepareTools(one, []))[0], "node 24.0.0 .node-version");
  assert.deepEqual([(await sees(one))[0], (await sees(two))[0], admin(`cat ${folder}/work.txt`)], ["v24.0.0", "v22.23.2", "changed"]);
  admin(`rm -r ${home}/tools/data/installs/node/24.0.0`);
  await client().prepareTools(one, []);
  assert.equal((await sees(one))[0], "v24.0.0");
  console.log("Another version counts from the next time on, only for its session, and a copy that is gone comes back.");

  // Everything that mise could run for a repository leaves a trace.
  const hostile = await session({ ...pinned, "mise.toml": '[hooks]\nenter = "touch /tmp/ran"\npreinstall = "touch /tmp/ran"\npostinstall = "touch /tmp/ran"\n[env]\n_.source = "./own.sh"\n[tools]\nnode = { version = "22.23.2", postinstall = "touch /tmp/ran" }\n', "own.sh": "touch /tmp/ran\n" });
  assert.deepEqual(installed(await client().prepareTools(hostile, []))[0], "node 22.23.2 mise.toml");
  const template = await session({ "mise.toml": '[env]\nA = "{{ exec(command=\'touch /tmp/ran\') }}"\n[tools]\nnode = "{{ exec(command=\'touch /tmp/ran; echo 22\') }}"\n' });
  assert.equal(failed(await client().prepareTools(template, []))[0]!.problem, "unreadable");
  assert.equal(admin("ls /tmp/ran 2>/dev/null || true"), "");
  console.log("Reading the versions ran nothing of the repository.");

  const gone = await session({ ".node-version": "99.0.0\n", "package.json": '{"packageManager":"pnpm@11.25.0"}' });
  assert.deepEqual(failed(await client().prepareTools(gone, [])).map(({ name, version, problem }) => [name, version, problem]), [["node", "99.0.0", "unknown-version"]]);
  const without = await client().prepareTools(gone, ["node@99.0.0"]);
  assert.deepEqual([installed(without), "skipped" in without && without.skipped], [["pnpm 11.25.0 package.json"], [{ name: "node", version: "99.0.0" }]]);

  // No network. What is there already still works, also for a session on another disk.
  admin("chown runner /data");
  for (const place of ["/data/octave", "/small/octave"]) assert.equal((await client().chooseStorage(place)).status, "accepted");
  const names = admin("cat /etc/resolv.conf");
  admin("echo nameserver 127.0.0.1 > /etc/resolv.conf");
  const fresh = await session({ ".node-version": "21.0.0\n" });
  const range = await session({ ".nvmrc": "21\n" });
  assert.equal(installed(await client().prepareTools(two, [])).length, 2);
  for (const id of [fresh, range]) assert.deepEqual(failed(await client().prepareTools(id, [])).map(({ name, problem }) => [name, problem]), [["node", "no-download"]]);
  assert.deepEqual(failed(await client({ programs: "/data/octave" }).prepareTools(two, [])).map(({ name, problem }) => [name, problem]), [["mise", "no-download"]]);
  admin(`printf '%s\\n' '${names}' > /etc/resolv.conf`);
  assert.deepEqual(installed(await client().prepareTools(range, [])).map((text) => text.split(".")[0]), ["node 21"]);
  console.log("A version that does not exist and a missing network are named, and what is there already needs no network.");

  // Another disk, first a small one. Then one that fills up although the first look said that there is enough.
  const small = { programs: "/small/octave" };
  const [full] = failed(await client(small).prepareTools(two, []));
  assert.deepEqual([full!.name, full!.problem], ["mise", "full"]);
  assert.match(full!.detail, /\/small\/octave has \d+ MB free/);
  const { space: _, ...unmeasured } = runtime.manifest.mise;
  assert.equal(failed(await client({ ...small, runtime: { ...runtime, manifest: { ...runtime.manifest, mise: unmeasured } } }).prepareTools(two, []))[0]!.problem, "full");
  assert.ok(Number(admin("du -sm /small/octave | cut -f1")) < 5);
  const large = { programs: "/data/octave" };
  await client(large).prepareTools(two, []);
  assert.deepEqual((await sees(two, large)).slice(0, 3), ["v22.23.2", "11.25.0", admin("ls -d /data/octave/tools/data/installs/node/22.23.2") + "/bin/node"]);
  assert.equal(own(fixture), before);
  console.log("A full disk is named and left empty, and the chosen disk gets the tools. What the person has there did not change.");
}, "storage");

/** Octave with the real agents, and what their commands said. */
async function withAgents(fixture: Fixture) {
  fixture.admin(machine);
  const { runtime, client } = await scriptedRunner(fixture);
  const app = await octave(fixture, { runtime, client: (more) => client(more) });
  const implementation = (id: string) => app.view().implementations.find(({ discussionId }) => discussionId === id)!;
  const results = async (id: string, seconds = 240) => {
    const isStopped = () => ["blocked", "setup-failed", "agent-refused"].includes(implementation(id).status);
    await app.until(() => isStopped() || !["streaming", "waiting", "stopping"].includes(app.lastRun(id)?.status ?? "streaming"), "the reply", seconds);
    assert.equal(app.lastRun(id)?.status, "completed", JSON.stringify([app.lastRun(id), implementation(id)]));
    const reply = app.view().entries.filter(({ runId, role }) => runId === app.lastRun(id).id && role === "agent").map(({ text }) => text).join("");
    return (JSON.parse(/\{"told".*\}/.exec(reply)![0]) as { told: [boolean, string][] }).told.map(([, text]) => text);
  };
  const plan = (...commands: string[]) => `PLAN:${JSON.stringify(commands.map((command): Use => ["Bash", { command, timeout: 600_000 }]))}`;
  return { app, implementation, results, plan };
}

const agents = () => withVps(async (fixture) => {
  const { app, implementation, results, plan } = await withAgents(fixture);
  try {
    // One from before, whose repository names its versions only later. Its agent leaves something in the checkout.
    const old = app.implement(plan("echo mine > work.txt; node --version"), "claude-code");
    assert.match((await results(old, 300))[0]!, /v1[68]/);
    assert.deepEqual(implementation(old).tools, { tools: [], skipped: [], machineNode: "18.20.4" });

    for (const [name, text] of Object.entries(pinned)) writeFileSync(join(app.repository, name), text);
    app.git("add", ".");
    app.git("-c", "user.name=Sample", "-c", "user.email=sample@example.invalid", "commit", "-qm", "versions");
    const setup = `(${seen}; echo $OWN_SETTING) > .setup-saw`;
    const both = (["claude-code", "codex"] as const).map((agent) => app.implement(plan(`${seen}; echo "[$OWN_SETTING]"`, "cat .setup-saw"), agent, setup));
    for (const [index, id] of both.entries()) {
      const [now, before] = await results(id);
      for (const text of [now!, before!]) assert.match(text, /v22\.23\.2\s+11\.25\.0\s+\S+\/tools\/data\/installs\/node\/22\.23\.2\/bin\/node\s+\S+pnpm/, text);
      // Codex does not read the profile itself any more.
      if (index === 1) assert.match(now!, /\[kept\]/);
      assert.deepEqual(implementation(id).tools!.tools.map(({ name, source }) => [name, source]), [["node", ".node-version"], ["pnpm", "package.json"]]);
    }
    console.log("The setup command and the commands of the real Claude Code and the real Codex have the same versions, although the profile puts Node 16 first.");

    const folder = fixture.admin(`dirname $(ls ${home}/session-*/work.txt)`);
    fixture.admin(`echo 22.23.2 > ${folder}/.node-version && chown runner ${folder}/.node-version`);
    assert.equal(app.core().handle({ type: "implementation.setup", implementationId: implementation(old).id, command: "node --version > .setup-saw" }).status, "accepted");
    await app.until(() => implementation(old).setup.state === "done" && implementation(old).status === "started", "the setup command");
    app.submit(old, plan("node --version; cat .setup-saw work.txt"));
    assert.match((await results(old))[0]!, /v22\.23\.2\s+v22\.23\.2\s+mine/);
    console.log("An implementation from before has its tools and a setup command with the next message, and keeps its changes.");
  } finally {
    app.close();
  }
}, "sandbox");

/** What an agent does in this repository, in its sandbox and without the network. One of its packages is compiled on Linux. */
const itself = () => withVps(async (fixture) => {
  fixture.admin("apt-get install -y --no-install-recommends make g++ >/dev/null 2>&1");
  const { app, implementation, results, plan } = await withAgents(fixture);
  try {
    execFileSync("/bin/sh", ["-c", `git -C "$1" archive HEAD | tar -x -C "$2"`, "sh", repositoryRoot, app.repository]);
    app.git("add", "-A");
    app.git("-c", "user.name=Sample", "-c", "user.email=sample@example.invalid", "commit", "-qm", "Octave");
    const checks = ["pnpm typecheck", "pnpm lint", "pnpm test:fast"];
    const id = app.implement(plan("node --version; pnpm --version", ...checks.map((check) => `${check} > "$TMPDIR/said" 2>&1; echo "exit $?"; tail -c 2500 "$TMPDIR/said"`)), "claude-code", "pnpm install --frozen-lockfile");
    const [versions, ...said] = await results(id, 900);
    assert.match(versions!, /v22\.23\.2\s+11\.25\.0/);
    assert.equal(implementation(id).setup.exitCode, 0);
    for (const [index, check] of checks.entries()) {
      console.log(`${check}: ${said[index]!.split("\n")[0]}`);
      if (!said[index]!.startsWith("exit 0")) console.log(said[index]);
    }
    assert.ok(said.every((text) => text.startsWith("exit 0")));
    console.log("After pnpm install --frozen-lockfile, the agent ran typecheck, lint and the unit tests of Octave in its sandbox.");
  } finally {
    app.close();
  }
}, "sandbox");

const parts: Record<string, () => Promise<void>> = { installs, agents, octave: itself, arm64: first("arm64"), x64: first("x64") };
const wanted = process.argv.slice(2);
const results = await Promise.allSettled((wanted.length ? wanted : Object.keys(parts)).map((name) => parts[name]!()));
for (const result of results) if (result.status === "rejected") console.error(result.reason);
process.exitCode = results.some(({ status }) => status === "rejected") ? 1 : 0;
