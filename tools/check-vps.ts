import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { withVps } from "./vps-fixture.ts";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { SshCommands } from "../packages/core/src/runners/ssh.ts";
import { exercise } from "./check-runner.ts";
import { DatabaseSync } from "node:sqlite";
import { CommandJournal } from "../packages/core/src/runners/journal.ts";
import { RunnerSetupError } from "../packages/core/src/runners/command.ts";

const source = readFileSync(new URL("../packages/core/src/runners/worker.py", import.meta.url), "utf8");

class InterruptedUpload extends SshCommands {
  protected override uploadWorker(content: string) {
    // EOF in transit. Even this syntactically valid prefix must never run.
    return super.uploadWorker(content.slice(0, content.indexOf("def supervise(")));
  }
}

async function finished(host: SshCommands, id: string) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const status = await host.status(id);
    if (status && status.state !== "running") return status;
    await delay(100);
  }
  throw Error("No outcome for " + id);
}

// Inject faults only into a disposable worker. Both failures happen after
// the SSH caller sent its last byte, at opposite sides of the launch commit.
async function checkRecovery(config: string, original: SshCommands) {
  const injected = (rollback: boolean) => source.replace("os.umask(0o077)", `
real_spawn = subprocess.Popen
def fail_once(*args, **kwargs):
    subprocess.Popen = real_spawn
    if len(sys.argv) == 3:
        (Path(__file__).parent / "simulated-limit").touch()
        raise BlockingIOError("temporary process limit")
    child = real_spawn(*args, **kwargs)
    if ${rollback ? "True" : "False"} and "pass_fds" in kwargs:
        raise OSError("connection lost before commit")
    return child
subprocess.Popen = fail_once
os.umask(0o077)`);
  const lost = new SshCommands("fixture", injected(true), { config });
  const request = { id: "rollback", session: "handover", command: "echo wrong >> attempts" };
  await assert.rejects(lost.start(request), /connection lost before commit/);
  assert.equal(await original.status(request.id), null);
  const recovered = new SshCommands("fixture", injected(false), { config });
  await recovered.start({ ...request, command: 'test -f ../simulated-limit && echo once >> attempts && cat attempts' });
  // No polling or recovery requests while the worker retries locally.
  await delay(900);
  const outcome = await finished(original, request.id);
  assert.equal(outcome.state, "completed");
  assert.equal(outcome.events.map(e => e.text).join(""), "once\n");
  assert.equal((await original.start(request)).state, "completed");
  await original.start({ id: "verify-once", session: request.session, command: "cat attempts" });
  assert.equal((await finished(original, "verify-once")).events[0]?.text, "once\n");
}

// The Debian fixture has no system manager. Exercise the worker against a
// private proc tree and a simulated systemctl response inside the container.
async function checkPamIdentity(config: string) {
  const checks = String.raw`
from unittest.mock import patch
with tempfile.TemporaryDirectory() as tmp:
    manager, helper = Path(tmp) / "42", Path(tmp) / "43"
    uid = os.getuid()
    scope = f"0::/user.slice/user-{uid}.slice/user@{uid}.service/init.scope\n"
    for proc, name, parent in [(manager, "systemd", 1), (helper, "(sd-pam)", 42)]:
        proc.mkdir()
        (proc / "comm").write_text(name + "\n")
        (proc / "status").write_text(f"PPid:\t{parent}\n")
        (proc / "cgroup").write_text(scope)
    with patch.object(subprocess, "check_output", return_value=b"42\n") as show:
        assert user_manager_pam(helper)
        for field, value in [(helper / "comm", "other\n"), (helper / "status", "PPid:\t41\n"),
                             (helper / "cgroup", scope + "other\n"), (manager / "comm", "other\n"),
                             (manager / "status", "PPid:\t41\n"), (manager / "cgroup", "0::/\n")]:
            original = field.read_text()
            field.write_text(value)
            assert not user_manager_pam(helper)
            field.write_text(original)
        show.return_value = b"41\n"
        assert not user_manager_pam(helper)
        show.side_effect = FileNotFoundError()
        assert not user_manager_pam(helper)
        show.side_effect = subprocess.TimeoutExpired("systemctl", 2)
        assert not user_manager_pam(helper)
`;
  const worker = new SshCommands("fixture", source.replace("def unused(folder):", checks + "\ndef unused(folder):"), { config });
  assert.deepEqual(await worker.probe(), { codex: false, claude: false });
}

await withVps(async ({ config, directory, restart }) => {
  await checkPamIdentity(config);
  const original = new SshCommands("fixture", source, { config });
  assert.deepEqual(await original.probe(), { codex: false, claude: false });
  await exercise(original);
  await checkRecovery(config, original);
  const prompt = { id: "waiting", session: "demo", command: "echo approved" };
  await original.ask(prompt, "Continue testing?");
  const run = await original.start({ id: "offline", session: "demo", command: "test -f /.dockerenv || exit 1; echo testing; until test -f release; do sleep .1; done; echo done > result && cat result" });
  const next = source + "\n# upgrade";
  const interrupted = new InterruptedUpload("fixture", next, { config });
  await assert.rejects(interrupted.start({ id: "partial", session: "demo", command: "echo unexpected" }), /Incomplete worker/);
  assert.equal(await original.status("partial"), null);
  assert.equal((await original.status("offline"))?.state, "running");
  assert.equal((await original.status("waiting"))?.state, "waiting");
  const updated = new SshCommands("fixture", next, { config });
  assert.equal((await updated.status("offline"))?.version, run.version);
  const release = await updated.start({ id: "release", session: "demo", command: "touch release" });
  assert.notEqual(release.version, run.version);
  const completed = await finished(updated, "offline");
  assert.equal(completed.state, "completed");
  assert.equal(completed.version, run.version);
  assert.equal(completed.events.map(e => e.text).join(""), "testing\ndone\n");
  assert.equal((await updated.status("waiting"))?.request, "Continue testing?");
  assert.equal((await updated.answer("waiting", true))?.version, run.version);
  await updated.ask({ ...prompt, id: "denied" }, "Continue?");
  assert.equal((await updated.answer("denied", false))?.state, "cancelled");
  assert.equal((await updated.answer("denied", true))?.state, "cancelled");
  const answered = await finished(updated, "waiting");
  assert.equal(answered.state, "completed");
  assert.equal(answered.version, run.version);
  assert.equal(answered.events.map(e => e.text).join(""), "approved\n");
  console.log("Launch rollback, autonomous recovery, interrupted upgrade and version pinning passed.");
  const followup = await updated.start({ id: "followup", session: "demo", command: "cat result" });
  assert.notEqual(followup.version, run.version);
  await delay(500);
  assert.equal((await updated.status("followup"))?.events[0]?.text, "done\n");
  function git(...args: string[]) {
    return execFileSync("git", args, { cwd: directory, encoding: "utf8" }).trim();
  }
  git("init", "-q");
  writeFileSync(join(directory, "tracked"), "original\n");
  writeFileSync(join(directory, ".gitignore"), "ignored\n");
  git("add", "tracked", ".gitignore");
  git("-c", "user.name=Sample", "-c", "user.email=sample@example.invalid", "commit", "-qm", "base");
  const commit = git("rev-parse", "HEAD");
  writeFileSync(join(directory, "tracked"), "staged");
  git("add", "tracked");
  writeFileSync(join(directory, "tracked"), "unstaged");
  writeFileSync(join(directory, "untracked"), "private");
  writeFileSync(join(directory, "ignored"), "private");
  await updated.checkout("project", "work", directory, commit);
  await updated.start({ id: "occupied", session: "occupied", command: "echo existing > keep" });
  await finished(updated, "occupied");
  await assert.rejects(updated.checkout("project", "occupied", directory, commit, true), RunnerSetupError);
  await updated.checkout("project", "pages", directory, commit, true);
  const pages = ["<p>First</p>", "<p>Second</p>"];
  assert.equal(await updated.handoff("pages", pages), true);
  assert.equal(await updated.handoff("pages", pages), true);
  assert.equal(await updated.handoff("pages", ["changed"]), false);
  await updated.start({ id: "read-pages", session: "pages", command:
    "cat .octave/mockups/approved.html .octave/mockups/approved-2.html" });
  assert.equal((await finished(updated, "read-pages")).events.map(e => e.text).join(""), pages.join(""));
  assert.equal((await updated.review("pages")).patch, "");
  const restricted = new SshCommands("fixture", source.replace('for process in Path("/proc").iterdir():',
    'for process in [Path("/proc") / str(os.getpid())]:').replace('descriptors = list((process / "fd").iterdir())',
    'raise PermissionError()'), { config });
  assert.equal(await restricted.delivery("pages", { operation: "remove", head: commit }), "process-inspection-denied");
  assert.equal((await updated.review("pages")).patch, "");
  await updated.start({ id: "edited-page", session: "pages", command: "echo edit >> .octave/mockups/approved.html" });
  await finished(updated, "edited-page");
  assert.equal(await updated.handoff("pages", pages), false);
  // Git ignores the mockups, so an edited one does not keep a merged worktree, as on this Mac.
  assert.equal(await updated.delivery("pages", { operation: "remove", head: commit }), true);
  assert.equal(await updated.handoff("work", pages), false);
  await updated.start({ id: "edit", session: "work", command:
    'test "$(cat tracked)" = original && test ! -e ignored && test ! -e untracked && rm tracked && echo new > added' });
  await updated.checkout("project", "other", directory, commit);
  assert.equal((await updated.status("edit"))?.state, "completed");
  assert.equal((await updated.review("other")).patch, "");
  const review = await updated.review("work");
  const listing = await updated.listing("work", "tracked");
  assert.deepEqual(listing.files.map(file => [file.path, file.status]), [["added", "new"], ["tracked", "deleted"]]);
  assert.equal(listing.files[1]!.current, null);
  assert.equal(Buffer.from(listing.files[1]!.original!.bytes!, "base64").toString(), "original\n");
  assert.equal(review.head, commit);
  assert.match(review.patch, /-original/);
  assert.match(review.patch, /\+new/);
  const file = join(directory, "core.sqlite");
  let db = new DatabaseSync(file);
  const lost = new CommandJournal(db, () => ({
    status: updated.status.bind(updated),
    cancel: updated.cancel.bind(updated),
    async start(request) {
      await updated.start(request);
      throw new Error("Dropped confirmation");
    },
  }));
  await assert.rejects(lost.enqueue("fixture", { id: "lost", session: "demo", command: "echo once" }), /Dropped/);
  assert.equal(lost.status("lost").state, null);
  db.close();
  db = new DatabaseSync(file);
  const offline = new CommandJournal(db, () => { throw new Error("Offline"); });
  await assert.rejects(offline.enqueue("new-default", { id: "pending", session: "demo", command: "exit 1" }));
  await assert.rejects(offline.cancel("pending"));
  db.close();
  db = new DatabaseSync(file);
  const restored = new CommandJournal(db, (name) => {
    assert.equal(name, "fixture");
    return updated;
  });
  await restored.recover();
  await restored.recover();
  assert.equal(restored.status("lost").state, "completed");
  assert.deepEqual(restored.status("lost").events.map(event => event.text), ["once\n"]);
  assert.equal(restored.status("pending").state, "cancelled");
  db.close();
  await updated.ask({ ...prompt, id: "restart" }, "Still waiting?");
  await updated.start({ ...prompt, id: "unsafe", command: "echo started; sleep 60" });
  restart();
  for (let attempt = 0; ; attempt++) {
    try {
      await updated.status("restart");
      break;
    } catch (error) {
      if (attempt >= 10) throw error;
      await delay(200);
    }
  }
  assert.equal((await updated.status("restart"))?.request, "Still waiting?");
  assert.equal((await updated.start({ ...prompt, id: "unsafe" })).state, "interrupted");
  assert.deepEqual(await updated.review("work"), review);
  assert.equal((await updated.status("offline"))?.state, "completed");
  await updated.answer("restart", true);
  await delay(500);
  assert.equal((await updated.status("restart"))?.state, "completed");
});

// Use a fresh host for the simulated CLIs and account checks so the upgrade
// and reboot fixtures cannot supply an existing session or installed agent.
await import("./check-runner-setup.ts");
await import("./check-discussion.ts");
await import("./check-remote-implementation.ts");
await import("./check-runner-agents.ts");
await import("./check-runner-connection.ts");
await import("./check-runner-storage.ts");
await import("./check-old-programs.ts");
await import("./check-runner-cleanup.ts");
await import("./check-runner-attachments.ts");
await import("./check-remote-access.ts");
await import("./check-runner-permissions.ts");
await import("./check-runner-tools.ts");
await import("./check-machine-setup.ts");
