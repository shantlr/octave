import { spawn } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { RunnerSetupError } from "../packages/core/src/runners/command.ts";
import { connect, encode, sampleRepository, source } from "./runner-storage-fixture.ts";
import { withVps } from "./vps-fixture.ts";

// What the worker does in a storage folder on a second disk, one request at a time.
await withVps(async ({ config, directory, admin, restart }) => {
  const { at, home, exists, list, finished, run } = connect(config, admin);
  // Disks, and folders that cannot be used

  const before = await home.storage(null);
  assert.equal(before.folder, "~/.octave-runner");
  assert.ok(before.free! > 0);
  assert.deepEqual(before.disks.map(({ mount, folder }) => [mount, folder]).sort(), [[null, "~/.octave-runner"], ["/data", "/data/octave"]]);
  assert.deepEqual(before.disks.map(disk => disk.free), before.disks.map(disk => disk.free).sort((a, b) => b - a));
  assert.deepEqual(await home.chooseStorage("/data/octave"), { status: "rejected", reason: "not-writable", detail: "runner" });
  assert.equal(exists("/data/octave"), false);
  admin("chown runner /data");
  admin("echo '/dev/sample /mnt/work ext4 defaults,nofail 0 2' >> /etc/fstab && mkdir -p /mnt/work && chown runner /mnt/work");
  assert.deepEqual(await home.chooseStorage("/mnt/work/octave"), { status: "rejected", reason: "not-mounted", detail: "/mnt/work" });
  assert.deepEqual(list("/mnt/work"), []);
  admin("ln -s /mnt/work /home/runner/shortcut");
  assert.deepEqual(await home.chooseStorage("~/shortcut/octave"), { status: "rejected", reason: "not-mounted", detail: "/mnt/work" });
  assert.deepEqual(await home.chooseStorage("/noexec/octave"), { status: "rejected", reason: "unsupported" });
  assert.equal((await home.chooseStorage("/full/octave")).status, "rejected");
  admin("touch /data/file && chown runner /data/file");
  assert.deepEqual(await home.chooseStorage("/data/file"), { status: "rejected", reason: "not-folder" });
  assert.deepEqual(await home.chooseStorage("/data/../etc"), { status: "rejected", reason: "invalid" });
  const chosen = await home.chooseStorage("/data/octave");
  assert.ok(chosen.status === "accepted" && chosen.storage.folder === "/data/octave" && chosen.storage.mount === "/data" && chosen.storage.free! > 0);
  const custom = await home.chooseStorage("/data/more/octave");
  assert.ok(custom.status === "accepted" && custom.storage.disks.some(disk => disk.mount === "/data" && disk.folder === "/data/more/octave"));
  const own = await home.chooseStorage("/home/runner/.octave-runner");
  assert.ok(own.status === "accepted" && own.storage.folder === "~/.octave-runner");
  console.log("Disk list, refused folders and a new storage folder passed.");

  // One session, cut off and disturbed

  const { commit, repository } = sampleRepository(directory);
  const data = at("/data/octave");
  const checkout = (session: string, implementation: boolean) => data.checkout("sample", session, repository, commit, implementation);
  const folder = (session: string) => "/data/octave/session-" + session;
  const branches = () => admin("git -c safe.directory='*' -C /data/octave/repo-sample for-each-ref --format='%(refname)' refs/heads");
  const isGone = (session: string) => !exists(folder(session)) && !exists("/data/octave/removed-" + session) && !branches().split("\n").includes("refs/heads/octave/" + session) &&
    !list("/data/octave/repo-sample/worktrees").includes("session-" + session);

  await checkout("used", true);
  await run(data, "used", "mkdir -p node_modules/deep && echo x > node_modules/deep/file && chmod 500 node_modules/deep && echo new > untracked.txt && echo ignored > local.log");
  await data.start({ id: "holds", session: "elsewhere", command: `cd ${folder("used")}/node_modules && exec sleep 300` });
  await delay(300);
  assert.equal(await data.discard("used", { kind: "dropped" }), false);
  await data.cancel("holds");
  await finished(data, "holds");
  // As when Linux hides the open files of another process.
  const denied = at("/data/octave", source.replace("descriptors = list((process / \"fd\").iterdir())", "raise PermissionError()"));
  assert.equal(await denied.discard("used", { kind: "dropped" }), "process-inspection-denied");
  // A connection of somebody else hides its open files, and stays longer than one of Octave that opens or closes.
  const session = spawn("ssh", ["-F", config, "fixture", "echo ready && exec sleep 300"], { stdio: ["ignore", "pipe", "ignore"] });
  await once(session.stdout, "data");
  assert.equal(await data.discard("used", { kind: "dropped" }), "process-inspection-denied");
  session.kill();
  await once(session, "exit");
  admin(`git -c safe.directory='*' -C /data/octave/repo-sample worktree lock ${folder("used")}`);
  assert.equal(await data.discard("used", { kind: "dropped" }), false);
  admin(`git -c safe.directory='*' -C /data/octave/repo-sample worktree unlock ${folder("used")}`);
  assert.equal(await data.discard("used", { kind: "brainstorm", expected: {} }), false);
  assert.ok(exists(folder("used") + "/node_modules/deep/file"));

  // Somebody enters between the last look and the move.
  const entered = at("/data/octave", source.replace("free = inactive(session) and unused(aside)", "free = False"));
  assert.equal(await entered.discard("used", { kind: "dropped" }), false);
  assert.ok(exists(folder("used") + "/node_modules/deep/file"));
  // The connection or the machine ends the worker, before and after the point of no return.
  const cut = (step: string) => source.replace(step, step.match(/^ */)![0] + "os._exit(1)\n" + step);
  await assert.rejects(at("/data/octave", cut("        try:\n            free = inactive(session)")).discard("used", { kind: "dropped" }));
  assert.equal(exists(folder("used")), false);
  await assert.rejects(data.start({ id: "too-early", session: "used", command: "true", setup: true }));
  await assert.rejects(at("/data/octave", cut("    delete_tree(aside_of(session))")).discard("used", { kind: "dropped" }));
  assert.ok(exists("/data/octave/removed-used/session/node_modules/deep/file"));
  assert.equal(await data.discard("used", { kind: "dropped" }), true);
  assert.equal(await data.discard("used", { kind: "dropped" }), true);
  assert.ok(isGone("used"), branches());
  await assert.rejects(checkout("used", true), RunnerSetupError);

  // Files of another account
  await checkout("foreign", true);
  await run(data, "foreign", "mkdir node_modules");
  admin(`mkdir ${folder("foreign")}/node_modules/root && touch ${folder("foreign")}/node_modules/root/file`);
  assert.equal(await data.discard("foreign", { kind: "dropped" }), "removal-failed");
  assert.equal(await data.discard("foreign", { kind: "dropped" }), "removal-failed");
  admin("rm -rf /data/octave/removed-foreign/session/node_modules/root");
  assert.equal(await data.discard("foreign", { kind: "dropped" }), true);
  assert.ok(isGone("foreign"));

  // A reboot leaves a run behind that nobody has asked about since.
  await checkout("rebooted", true);
  await data.start({ id: "lost", session: "rebooted", command: "sleep 300" });
  assert.equal(await data.discard("rebooted", { kind: "dropped" }), false);
  restart();
  for (let attempt = 0; attempt < 20 && !(await data.probe().catch(() => undefined)); attempt++) await delay(200);
  assert.equal(await data.discard("rebooted", { kind: "dropped" }), true);

  // A discussion gets its checkout again.
  const shared = { "brief/brief.md": encode("Shared") };
  await checkout("talk", false);
  await data.brainstorm("talk", { expected: {}, next: shared });
  assert.equal(await data.discard("talk", { kind: "brainstorm", expected: {} }), "changed");
  await assert.rejects(at("/data/octave", cut("    delete_tree(aside_of(session))")).discard("talk", { kind: "brainstorm", expected: shared }));
  await checkout("talk", false);
  assert.equal(await run(data, "talk", "git rev-parse HEAD"), commit + "\n");
  assert.deepEqual(await data.brainstorm("talk"), {});
  assert.equal(exists("/data/octave/removed-talk"), false);
  assert.equal(await data.discard("talk", { kind: "brainstorm", expected: {} }), true);
  assert.ok(isGone("talk") && !exists("/data/octave/brainstorm-talk"));

  // The disk goes away
  admin("mv /data/octave /data/unmounted");
  await assert.rejects(data.status("holds"), /storage folder \/data\/octave is not available/);
  await assert.rejects(checkout("later", true), RunnerSetupError);
  assert.equal((await home.storage("/data/octave")).free, null);
  assert.equal(exists("/data/octave"), false);
  admin("mv /data/unmounted /data/octave");
  assert.equal((await data.status("holds"))?.state, "cancelled");
  console.log("Used, locked, unreadable, interrupted and foreign checkouts and a missing disk passed.");
}, "storage");
