import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { RunnerSetupIssue } from "@octave/contracts";
import { RunnerRuntimeError, type RunnerRuntime } from "../packages/core/src/runners/command.ts";
import { SshCommands, type SshOptions } from "../packages/core/src/runners/ssh.ts";
import { builtRuntime, systemFolder as home, workerSource } from "./runner-agents.ts";
import { withVps, type Fixture } from "./vps-fixture.ts";

// Where the worker installs Node, the adapters and the agents, when an installation counts as finished, and what it removes.
// The packages are real. `x64` and `arm64` only do the first installation, on that kind of machine. `incomplete` and `storage` do the rest.
const data = "/data/octave";

async function tools({ config, directory, admin }: Fixture) {
  const runtime = await builtRuntime(directory);
  const client = (options: SshOptions = {}, source = workerSource) => new SshCommands("fixture", source, { config, runtime, ...options });
  const list = (folder: string) => admin(`ls -A '${folder}' 2>/dev/null || true`).split("\n").filter((name) => /^(node|adapters|runner|cli|installing|removing)-/.test(name) && name !== "runtime-lock");
  const problem = async (work: Promise<unknown>): Promise<RunnerSetupIssue> => {
    const error = await work.then(() => undefined, (reason: unknown) => reason);
    assert.ok(error instanceof RunnerRuntimeError, String(error));
    return error.issue;
  };
  const asRunner = (command: string) => admin(`su runner -c "${command.replaceAll('"', '\\"').replaceAll("$", "\\$")}"`);
  return { runtime, client, list, problem, asRunner, admin, adapters: `adapters-${runtime.manifest.adapters}`, node: `node-${runtime.manifest.node.version}` };
}

/** A setting of the person that leaves out optional packages, and then a part that is gone. */
const install = (arch: "x64" | "arm64") => () => withVps(async (fixture) => {
  const { client, asRunner, admin, adapters } = await tools(fixture);
  asRunner("echo omit=optional > ~/.npmrc");
  const started = Date.now();
  await client().prepareAgent("sample");
  const mark = () => JSON.parse(admin(`cat ${home}/${adapters}/.octave-complete`)) as Record<string, number>;
  const programs = Object.keys(mark());
  assert.equal(programs.length, 2);
  for (const name of programs) assert.match(name, new RegExp(`-linux-${arch}/`));
  const seconds = Math.round((Date.now() - started) / 1000);
  // As npm leaves it when it could not install one.
  admin(`rm -r ${home}/${adapters}/node_modules/@openai/codex-linux-${arch}`);
  await client().prepareAgent("sample");
  assert.deepEqual(Object.keys(mark()), programs);
  console.log(`${arch}: Claude Code and Codex are installed and run after ${seconds} s although npm skips optional packages, and a missing one is noticed and installed again.`);
}, false, arch);

/** What `check-runner-agents.ts` keeps for later checks, so that only the installations that matter here download anything. */
const fromCache = async ({ admin, node, adapters, client }: Awaited<ReturnType<typeof tools>>) => {
  admin(`mkdir -p ${home} && for part in ${node} ${adapters}; do test ! -d /runtime/$part || cp -a /runtime/$part ${home}/; done; chown -R runner ${home} && chmod 700 ${home}`);
  await client().prepareAgent("sample");
};

/** What a run has while its agent works: its record, a note about its programs, and the lock of its supervisor. */
const working = ({ asRunner }: Awaited<ReturnType<typeof tools>>, names: string[]) => {
  const put = (path: string, text: string) => asRunner(`echo ${Buffer.from(text).toString("base64")} | base64 -d > ${path}`);
  const lease = `${home}/agents/works/run.db.lease`;
  asRunner(`mkdir -p ${home}/agents/works ${home}/uses && touch ${home}/agents/works/run.db`);
  put(`${home}/uses/works`, JSON.stringify({ storage: home, runtime: names }));
  put("~/works.py", `import sqlite3, time\nlock = sqlite3.connect("${lease}", isolation_level=None)\nlock.execute("BEGIN IMMEDIATE")\nopen("${home}/agents/works/ready", "w").close()\ntime.sleep(3000)\n`);
  asRunner("setsid python3 ~/works.py > /dev/null 2>&1 < /dev/null &");
  asRunner(`timeout 10 sh -c 'until test -e ${home}/agents/works/ready; do sleep .1; done'`);
};
/** The record stays, because Octave has not read it. */
const ends = ({ admin }: Awaited<ReturnType<typeof tools>>) => admin("for one in /proc/[0-9]*; do tr '\\0' ' ' < $one/cmdline 2>/dev/null | grep -q '^python3 .*works.py' && kill $(basename $one); done; sleep .3");

/** Installed by an Octave from before this check: complete, and later not. */
const incomplete = () => withVps(async (fixture) => {
  const all = await tools(fixture);
  const { client, list, admin, runtime, adapters, node } = all;
  const runner = `runner-${runtime.manifest.runner}.mjs`;
  const inode = (path: string) => admin(`stat -c %i '${path}'`);
  await fromCache(all);
  admin(`rm ${home}/${adapters}/.octave-complete`);
  const before = inode(`${home}/${adapters}`);
  await client().prepareAgent("sample");
  assert.equal(inode(`${home}/${adapters}`), before, "A complete one stays");
  // npm said that this one is fine.
  admin(`rm -r ${home}/${adapters}/node_modules/@anthropic-ai/claude-agent-sdk-linux-* ${home}/${adapters}/.octave-complete`);
  working(all, [node, adapters, runner]);
  await client().prepareAgent("sample");
  assert.deepEqual(list(home).sort(), [adapters, `${adapters}.2`, node, runner].sort());
  assert.equal(inode(`${home}/${adapters}`), before, "An agent works with the incomplete one");
  ends(all);
  assert.deepEqual(await client().tidy(), []);
  assert.deepEqual(list(home).sort(), [`${adapters}.2`, node, runner].sort());
  console.log("An incomplete installation from before is noticed and replaced, and stays until its agent is done.");
}, false);

const storage = () => withVps(async (fixture) => {
  const all = await tools(fixture);
  const { client, list, problem, asRunner, admin, runtime, adapters, node } = all;
  const onData = (source = workerSource, options: SshOptions = {}) => client({ programs: data, ...options }, source);
  const size = (folder: string) => Number(admin(`du -sm '${folder}' | cut -f1`));
  const runner = `runner-${runtime.manifest.runner}.mjs`;

  await fromCache(all);
  // Another disk, while an agent works. First with everything that can go wrong.
  working(all, [node, adapters, runner]);
  admin("chown runner /data");
  for (const folder of [data, "/small/octave"]) assert.equal((await client().chooseStorage(folder)).status, "accepted");
  asRunner(`mkdir -p ${home}/cli-claude/bin ${home}/cli-claude/lib ~/.local/bin && printf '#!/bin/sh\\necho 1\\n' > ${home}/cli-claude/lib/claude && chmod 700 ${home}/cli-claude/lib/claude && ln -s ../lib/claude ${home}/cli-claude/bin/claude && cp ${home}/cli-claude/lib/claude ~/.local/bin/claude`);
  const old = list(home);
  const kept = () => assert.deepEqual(list(home), old, "Nothing on the old disk is deleted");
  const full = await problem(client({ programs: "/small/octave" }).prepareAgent("sample"));
  assert.equal(full.problem, "full");
  assert.match(full.detail!, /^\/small\/octave has \d+ MB free and needs about \d+ MB$/);
  // The disk fills up although the first look said that there is enough.
  const { space: _, ...unmeasured } = runtime.manifest;
  assert.equal((await problem(client({ programs: "/small/octave", runtime: { ...runtime, manifest: unmeasured } }).prepareAgent("sample"))).problem, "full");
  assert.ok(size("/small/octave") < 5, "It gives the space back");
  kept();
  await assert.rejects(onData(workerSource.replace("        new.rename(target)\n        delete_tree(cache)", "        os._exit(1)")).prepareAgent("sample"));
  assert.ok(list(data).includes("installing-adapters"));
  kept();
  // npm says that all is well, and nothing is there.
  const forgetful = await problem(onData(workerSource.replace("        require_agents(wanted, arch)\n", "").replace('"--include=optional", "--cache"', '"--omit=optional", "--cache"')).prepareAgent("sample"));
  assert.equal(forgetful.problem, "incomplete");
  assert.match(forgetful.detail!, /^Claude Code for linux-\w+ is missing; Codex for linux-\w+ is missing$/);
  // npm finds a package by its content, and the interrupted try has downloaded this one.
  admin(`rm -rf ${data}/adapters-cache`);
  const broken: RunnerRuntime = structuredClone(runtime);
  broken.files.lock = broken.files.lock.replaceAll(/codex-(0[\d.]+-linux)/g, "codex-gone-$1");
  broken.manifest.adapters = createHash("sha256").update(`${broken.files.lock}\0${broken.files.patches}`).digest("hex");
  assert.deepEqual(await problem(onData(workerSource, { runtime: broken }).prepareAgent("sample")), { problem: "no-download", detail: "Codex from npm: E404" });
  kept();
  assert.deepEqual(list(data).filter((name) => name.startsWith("adapters-") && name !== "adapters-cache"), [], "Nothing unfinished counts");
  console.log("A full disk, an interruption, a package that npm leaves out and one that is not there are named. The old disk keeps everything.");

  const used = size(home);
  await onData().prepareAgent("sample");
  assert.deepEqual(list(data).sort(), [adapters, "cli-claude", node, runner].sort());
  assert.equal(asRunner(`${data}/cli-claude/bin/claude`), "1");
  assert.deepEqual(list(home), old.filter((name) => name !== "cli-claude"), "An agent still works there");
  ends(all);
  assert.deepEqual(await onData().tidy(), []);
  assert.deepEqual(list(home), []);
  assert.ok(size(home) < 5 && used > 500);
  assert.equal(asRunner("~/.local/bin/claude"), "1", "The person's own program stays");
  // The runner has its own npm for this one, with the same setting.
  asRunner("echo omit=optional > ~/.npmrc");
  assert.notEqual(await onData().setup("codex", true), "install-failed");
  assert.match(asRunner(`${data}/cli-codex/bin/codex --version`), /codex/);
  assert.deepEqual(list(home), []);
  assert.deepEqual(await onData().probe(), { codex: true, claude: true });
  console.log("The next start installs everything on the new disk, and the old copies go once their agent is done.");

  // An update, and then no disk. A session on the old disk is no exception.
  const files = { ...runtime.files, runner: `${runtime.files.runner}\n// updated\n` };
  const next = { manifest: { ...runtime.manifest, runner: createHash("sha256").update(files.runner).digest("hex") }, files };
  await onData(workerSource, { runtime: next }).prepareAgent("sample");
  assert.ok(!list(data).includes(runner) && list(data).includes(`runner-${next.manifest.runner}.mjs`));
  assert.deepEqual(list(home), []);
  admin(`mv ${data} /data/unmounted`);
  for (const options of [{}, { storage: data }]) assert.deepEqual(await problem(onData(workerSource, options).prepareAgent("sample")), { problem: "not-mounted", detail: data });
  assert.deepEqual(await problem(onData().requireSubscription("claude")), { problem: "not-mounted", detail: data });
  assert.deepEqual([list(home), admin(`test -e ${data} && echo there || true`)], [[], ""]);
  admin(`mv /data/unmounted ${data}`);
  await onData().prepareAgent("sample");
  console.log("An update installs nothing on the old disk, and neither does a disk that is not mounted.");
}, "storage");

const parts: Record<string, () => Promise<void>> = { incomplete, storage, arm64: install("arm64"), x64: install("x64") };
const wanted = process.argv.slice(2);
const results = await Promise.allSettled((wanted.length ? wanted : Object.keys(parts)).map((name) => parts[name]!()));
for (const result of results) if (result.status === "rejected") console.error(result.reason);
process.exitCode = results.some(({ status }) => status === "rejected") ? 1 : 0;
