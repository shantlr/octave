import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Core } from "../packages/core/src/core.ts";
import { Store } from "../packages/core/src/store.ts";
import { designReference, emptyBrief, renderBrief } from "@octave/contracts";
import { FakeCodex } from "../packages/agent-acp/test/steering/fake-codex.ts";
import { ScriptedAgent } from "../packages/core/src/agent.ts";
import { scenarios, fixtureIds } from "../packages/core/src/scenarios.ts";
import { sshDiscussions } from "../packages/core/src/runners/ssh.ts";
import { RunnerSetupError } from "../packages/core/src/runners/command.ts";
import { runnerAgents, type Turn } from "./runner-agents.ts";
import { runnerCatalog, selections } from "./runner-octave.ts";
import { withVps } from "./vps-fixture.ts";

const sampleSelection = selections.codex;
let release = () => {};
const released = new Promise<void>((resolve) => (release = resolve));

async function play({ agent, prompt, text, cwd, resumed, say, sh }: Turn) {
  assert.ok(agent instanceof FakeCodex);
  assert.equal((agent.turn["sandboxPolicy"] as { type: string }).type, "workspaceWrite");
  if (prompt.includes("Resolve the conflicts preserving both changes")) {
    assert.ok(resumed);
    const target = prompt.split("Merge commit ").at(-1)!.split(/\s/)[0]!;
    const git = "git -c user.name=Sample -c user.email=sample@example.invalid";
    sh(`! ${git} merge --no-edit ${target} && grep -q '<<<<<<<' result.txt && printf 'ok and updated' > result.txt && ${git} commit -qam Resolved`);
    say("Resolved");
  } else if (text.endsWith("Concurrent")) {
    assert.match(cwd, /brainstorm-/);
    say("Drafting… ");
    await released;
    sh("mkdir -p brief && printf 'Concurrent brief' > brief/brief.md");
    say("brief ready");
  } else {
    assert.ok(prompt.includes("Run the fixture tests"));
    sh("test -f /.dockerenv && test ! -e result.txt");
    say("Testing… ");
    if (sh("test -f prepared && echo yes || true").trim()) {
      assert.ok(prompt.includes(".octave/mockups/approved.html"));
      assert.equal(sh("cat .octave/mockups/approved.html"), "<main>Approved view</main>");
      await released;
    }
    await delay(2000);
    sh("printf ok > result.txt");
    say("tests passed");
  }
}

await withVps(async (vps) => {
  const fixture = vps.directory;
  const config = join(fixture, "desktop-ssh");
  writeFileSync(config, readFileSync(vps.config));
  const agents = await runnerAgents(vps, { play });
  const client = agents.client({ config });
  const directory = join(fixture, "delivery-repo");
  mkdirSync(directory);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: directory, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.name", "Sample");
  git("config", "user.email", "sample@example.invalid");
  git("commit", "--allow-empty", "-qm", "root");
  const before = git("worktree", "list", "--porcelain");
  const runners = sshDiscussions(async () => client, async () => { throw new Error("No attachments here"); });
  const deliver = client.delivery.bind(client);
  let dropTransfer = false;
  let committed = false;
  let removals = 0;
  client.delivery = async (session, request) => {
    if (request.operation === "remove" && ++removals === 1) return "process-inspection-denied";
    const answer = await deliver(session, request);
    if (dropTransfer && request.operation === "commit") committed = true;
    if (committed && dropTransfer && request.operation === "export") {
      dropTransfer = false;
      throw new Error("Lost pack after commit");
    }
    return answer;
  };
  const agent = Object.defineProperty(new ScriptedAgent({ script: scenarios.empty.script }), "catalog", { value: runnerCatalog });
  let interrupt = false;
  const open = () => Core.start({
    implementationFolder: join(fixture, "implementations"),
    projectsFolder: join(fixture, "projects"),
    afterCompletionStep: async step => {
      if (interrupt && step === "moved") {
        interrupt = false;
        throw Error("Confirmation interrupted");
      }
    },
    databasePath: join(fixture, "remote.sqlite"), agent, record() {}, onEvent() {},
    scenario: { ...scenarios.empty, projects: scenarios["busy-workspace"].projects },
    discussionRunners: { ...runners, pollMs: 80, retryMs: 500 },
  });
  let core = open();
  const view = () => core.handle({ type: "workspace.get" });
  const item = (id: string) => view().implementations.find(i => i.discussionId === id)!;
  async function until(id: string, check: () => boolean) {
    for (let i = 0; i < 250; i++) {
      if (check()) return;
      await delay(80);
    }
    throw Error("Implementation timed out: " + JSON.stringify([item(id).status, item(id).issue, item(id).completion, item(id).setup, view().runs.map(r => [r.status, r.failure, r.accountProblem, r.runnerSetup])]));
  }
  try {
    const inspected = await core.review.read({ type: "repository.inspect", path: directory });
    assert.ok("status" in inspected && inspected.status === "found" && "path" in inspected);
    const projectId = fixtureIds.octave;
    assert.equal(core.handle({ type: "repositories.save", projectId, paths: [inspected.path] }).status, "accepted");
    const repositoryId = view().repositories.find(repo => repo.projectId === projectId)!.id;
    core.handle({ type: "runner.add", name: "Fixture", host: "fixture" });
    const runner = view().runners![0]!.id;
    core.handle({ type: "runner.prefer", projectId, mode: "implementation", runner });
    const launch = (launchId: string, setupCommand: string | null, revisionId?: string) => {
      const request = { type: "implementation.launch", launchId, repositoryId, baseRef: git("symbolic-ref", "HEAD"),
        base: git("rev-parse", "HEAD"), selection: sampleSelection, setupCommand,
        source: revisionId ? { type: "brief" as const, revisionId } : { type: "goal" as const, goal: "Run the fixture tests", discussionId: null } } as const;
      const result = core.handle(request);
      assert.equal(result.status, "accepted");
      assert.deepEqual(core.handle(request), { ...result, duplicate: true });
      return result.discussionId;
    };
    const discussionId = "planning";
    core.handle({ type: "discussion.create", projectId, discussionId, title: "Test a change", runner: "local" });
    core.handle({ type: "design.add", discussionId, revisionId: "page", title: "Page", html: "<main>Approved view</main>",
      source: { kind: "paste" }, place: { type: "separate" } });
    core.handle({ type: "design.approve", approvalId: "mark", revisionId: "page" });
    const design = core.designOf("page")!;
    const brief = { ...emptyBrief, goal: "Run the fixture tests", artifacts: [designReference(design, design.label)] };
    const markdown = renderBrief({ discussion: view().discussions.find(d => d.id === discussionId)!, projects: view().projects, decisions: [], brief });
    assert.equal(core.handle({ type: "brief.approve", discussionId, revisionId: "approved", brief, markdown }).status, "accepted");
    const id = launch("remote-setup", "test -f /.dockerenv && test ! -f prepared && touch prepared && echo ready && sleep 2", "approved");
    await until(id, () => item(id).setup.output.includes("ready"));
    core.close();
    core = open();
    await until(id, () => view().entries.some(entry => entry.discussionId === id && entry.role === "agent" && entry.text.includes("Testing…")));
    const parallel = "concurrent-discussion";
    assert.equal(core.handle({ type: "discussion.create", projectId, discussionId: parallel, title: "Concurrent", runner }).status, "accepted");
    const submission = core.handle({ type: "message.submit", submissionId: "concurrent", discussionId: parallel, text: "Concurrent", selection: sampleSelection });
    assert.equal(submission.status, "accepted");
    const textOf = (discussion: string) => view().entries.filter(entry => entry.discussionId === discussion && entry.role === "agent").map(entry => entry.text).join("");
    await until(id, () => textOf(parallel).trim() === "Drafting…");
    const both = (status: string, lost: boolean) => [id, parallel].every(discussion =>
      view().runs.some(r => r.discussionId === discussion && r.status === status && (r.outage?.state === "lost") === lost));
    assert.ok(both("streaming", false));
    for (const mode of ["discussion", "implementation"] as const) {
      core.handle({ type: "runner.prefer", projectId, mode, runner: "local" });
      core.handle({ type: "runner.prefer", projectId: null, mode, runner: "local" });
    }
    core.handle({ type: "runner.enable", id: runner, enabled: false });
    assert.equal(core.runnerHost(runner, true), undefined);
    // Break only the desktop SSH configuration. The fixture's own control
    // connection releases the agents once the restarted core is offline.
    renameSync(config, config + ".offline");
    execFileSync("/usr/bin/pkill", ["-f", config]);
    await until(id, () => both("streaming", true));
    core.close();
    core = open();
    await until(id, () => both("streaming", true));
    release();
    await delay(2600);
    assert.ok(both("streaming", true));
    assert.equal(view().briefs[parallel]?.plan, undefined);
    renameSync(config + ".offline", config);
    await until(id, () => both("completed", false));
    assert.equal(view().briefs[parallel]?.plan?.outcomes[0]?.document, "Concurrent brief");
    core.close();
    core = open();
    assert.ok(both("completed", false));
    assert.equal(textOf(parallel), "Drafting… brief ready");
    assert.equal(view().runs.filter(r => [parallel, id].includes(r.discussionId)).length, 2);
    for (const discussion of [id, parallel]) {
      expectPinned(discussion);
    }
    function expectPinned(discussion: string) {
      assert.equal(view().discussions.find(d => d.id === discussion)?.runnerId, runner);
      assert.equal(core.runnerHost(runner), "fixture");
    }
    core.handle({ type: "runner.enable", id: runner, enabled: true });
    core.handle({ type: "runner.prefer", projectId, mode: "implementation", runner });
    console.log("Concurrent Brainstorm and Implementation recovered once after SSH loss and two core restarts.");
    assert.equal(item(id).setup.state, "done");
    assert.equal(view().entries.filter(entry => entry.discussionId === id && entry.role === "agent").map(entry => entry.text).join(""), "Testing… tests passed");
    assert.match((await client.review(item(id).branch!.slice("octave/".length))).patch, /result.txt/);
    const files = await core.review.read({ type: "review.files", discussionId: id, repositoryId });
    assert.ok("changes" in files && typeof files.changes === "object");
    assert.equal(files.changes.files.find(file => file.path === "result.txt")?.status, "new");
    const detail = await core.review.read({ type: "review.file", discussionId: id, repositoryId, path: "result.txt" });
    assert.ok("file" in detail && typeof detail.file === "object" && detail.file.current.type === "text");
    assert.equal(detail.file.current.text, "ok");
    async function save(discussionId: string) {
      const saved = await core.complete({ type: "completion.snapshot", discussionId });
      assert.ok(saved.status === "snapshot" && saved.path, JSON.stringify(saved));
      assert.equal(existsSync(join(saved.path, ".git")), false);
      assert.equal(existsSync(join(saved.path, ".octave/mockups/approved.html")), false);
      return saved.path;
    }
    const snapshot = await save(id);
    assert.equal(readFileSync(join(snapshot, "result.txt"), "utf8"), "ok");
    assert.equal(await save(id), snapshot);
    assert.equal(await save(id), snapshot);
    await core.cleanUpStorage();
    assert.ok(existsSync(snapshot));
    const failed = launch("remote-fail", "if test ! -f tried; then touch tried; echo problem >&2; exit 7; fi");
    await until(failed, () => item(failed).status === "setup-failed");
    assert.equal(item(failed).setup.exitCode, 7);
    assert.match(item(failed).setup.output, /problem/);
    assert.equal(view().runs.some(r => r.discussionId === failed), false);
    core.handle({ type: "implementation.decide", implementationId: item(failed).id, choice: "retry-setup" });
    await until(failed, () => item(failed).setup.state === "done");
    const skipped = launch("remote-none", null);
    await until(skipped, () => view().runs.some(r => r.discussionId === skipped && r.status === "completed"));
    assert.equal(item(skipped).setup.state, "none");
    const stopped = launch("remote-stop", "echo started; sleep 40");
    await until(stopped, () => item(stopped).setup.output.includes("started"));
    core.handle({ type: "implementation.decide", implementationId: item(stopped).id, choice: "stop-setup" });
    await until(stopped, () => item(stopped).status === "setup-failed");
    assert.equal(view().runs.some(r => r.discussionId === stopped), false);
    assert.equal(git("worktree", "list", "--porcelain"), before);
    assert.equal(agent.stats.connections, 0);
    // Start from the same empty commit as the other simulated turns.
    const closed = launch("remote-closed", null);
    await until(closed, () => view().runs.some(r => r.discussionId === closed && r.status === "completed"));
    const ref = "refs/heads/delivery";
    git("branch", "delivery", "HEAD");
    assert.equal((await core.complete({ type: "delivery.save", repositoryId,
      delivery: { mode: "local", targetRef: null, removesCheckout: true, method: "merge" } })).status, "accepted");
    const preview = async (discussionId: string) => {
      const answer = await core.complete({ type: "completion.look", discussionId });
      assert.ok("look" in answer && answer.look.status === "open", JSON.stringify(answer));
      return answer.look.preview;
    };
    const choice = await core.complete({ type: "completion.choose-target", discussionId: id, targetRef: ref });
    assert.equal(choice.status, "accepted", JSON.stringify(choice));
    const initial = await preview(id);
    assert.equal(initial.checkout, null);
    assert.ok(initial.uncommitted?.commitToken, JSON.stringify(initial.blocked));
    const merge = { type: "completion.merge" as const, discussionId: id, operationId: "remote-delivery", removesCheckout: true, token: initial.uncommitted.commitToken };
    const advanced = git("commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "New destination");
    git("update-ref", ref, advanced);
    assert.deepEqual(await core.complete(merge), { status: "rejected", reason: "stale" });
    assert.equal(git("rev-parse", ref), advanced);
    merge.token = (await preview(id)).uncommitted!.commitToken!;
    interrupt = true;
    await assert.rejects(core.complete(merge).then(answer => assert.fail(JSON.stringify(answer))), /Confirmation interrupted/);
    const result = git("rev-parse", ref);
    assert.equal(git("show", ref + ":result.txt"), "ok");
    core.close();
    core = open();
    await until(id, () => item(id).completion?.cleanup.state === "removed");
    assert.equal(removals, 2);
    assert.deepEqual(await core.complete(merge), { status: "merged", duplicate: true });
    assert.equal(git("rev-parse", ref), result);
    assert.equal(git("rev-list", "--count", ref, "^HEAD"), "3");
    assert.equal(git("worktree", "list", "--porcelain"), before);
    console.log("Remote commit, stale target, merge recovery and cleanup passed.");
    const session = item(skipped).branch!.slice("octave/".length);
    async function run(key: string, command: string) {
      let state = await client.start({ id: key, session, command });
      while (state.state === "running") {
        await delay(80);
        state = (await client.status(key))!;
      }
      assert.equal(state.state, "completed");
    }
    const pending = await preview(skipped);
    assert.ok(existsSync(snapshot));
    await core.cleanUpStorage();
    assert.equal(existsSync(snapshot), false);
    const editable = await save(skipped);
    writeFileSync(join(editable, "result.txt"), "my changes");
    assert.deepEqual(await core.complete({ type: "completion.snapshot", discussionId: skipped }), { status: "rejected", reason: "edited" });
    assert.match((await client.review(session)).patch, /\+ok/);
    assert.ok(pending.uncommitted?.commitToken, JSON.stringify(pending.blocked));
    await run("agent-commit", "echo updated > result.txt && git add result.txt && git -c user.name=Sample -c user.email=sample@example.invalid commit -qm reviewed");
    const second = { ...merge, discussionId: skipped, operationId: "checked-out", removesCheckout: false, token: pending.uncommitted.commitToken };
    assert.deepEqual(await core.complete(second), { status: "rejected", reason: "stale" });
    const local = join(directory, "personal.txt");
    writeFileSync(local, "local");
    assert.equal((await preview(skipped)).blocked?.code, "target-dirty");
    assert.equal(readFileSync(local, "utf8"), "local");
    unlinkSync(local);
    const ready = await preview(skipped);
    assert.ok(ready.token, JSON.stringify(ready.blocked));
    assert.deepEqual(await core.complete({ ...second, token: ready.token }), { status: "merged", duplicate: false });
    assert.equal(git("rev-parse", "HEAD"), ready.source);
    await core.cleanUpStorage();
    assert.equal(readFileSync(join(editable, "result.txt"), "utf8"), "my changes");
    console.log("Snapshot refresh, merge independence and idle cleanup passed.");
    assert.equal(readFileSync(join(directory, "result.txt"), "utf8"), "updated\n");
    const resumed = await client.start({ id: "resumed", session, command: "sleep 30" });
    assert.equal(resumed.state, "running");
    await core.complete({ type: "completion.clean-up", discussionId: skipped });
    await until(skipped, () => !!item(skipped).completion?.cleanup.issue);
    assert.equal((await client.status("resumed"))?.state, "running");
    await client.cancel("resumed");
    while ((await client.status("resumed"))?.state === "running") await delay(80);
    await run("late-edit", "echo newer >> result.txt");
    await core.complete({ type: "completion.clean-up", discussionId: skipped });
    await until(skipped, () => !!item(skipped).completion?.cleanup.issue);
    assert.match((await client.review(session)).patch, /newer/);
    assert.equal(git("worktree", "list", "--porcelain").split("worktree ").length, 2);
    console.log("Stale source, dirty checkout, exact fast-forward and preservation of newer remote edits passed.");
    // The setup retry also edited result.txt from the original base.
    const conflict = { ...second, discussionId: failed, operationId: "conflicting" };
    core.handle({ type: "runner.prefer", projectId, mode: "implementation", runner: "local" });
    core.close();
    core = open();
    expectPinned(failed);
    conflict.token = (await preview(failed)).uncommitted!.commitToken!;
    const original = git("rev-parse", "HEAD");
    dropTransfer = true;
    assert.equal((await core.complete(conflict)).status, "rejected");
    assert.equal(dropTransfer, false);
    const afterLoss = await preview(failed);
    assert.ok(afterLoss.conflict, JSON.stringify(afterLoss.blocked));
    assert.equal((await core.complete(conflict)).status, "rejected");
    assert.equal((await preview(failed)).source, afterLoss.source);
    assert.equal(git("rev-parse", "HEAD"), original);
    const asked = await core.complete({ type: "completion.ask-resolution", discussionId: failed, submissionId: "resolve", version: afterLoss.conflict.version });
    assert.equal(asked.status, "accepted", JSON.stringify(asked));
    await until(failed, () => view().runs.filter(r => r.discussionId === failed && r.status === "completed").length === 2);
    const resolved = await preview(failed);
    assert.ok(resolved.token, JSON.stringify(resolved.blocked));
    assert.equal(git("rev-parse", "HEAD"), original);
    assert.equal((await core.complete({ ...conflict, token: resolved.token })).status, "merged");
    assert.equal(git("show", "HEAD:result.txt"), "ok and updated");
    assert.equal(git("rev-list", "--count", "HEAD", "^" + original), "2");
    assert.equal(git("worktree", "list", "--porcelain").split("worktree ").length, 2);
    assert.equal(agent.stats.connections, 0);
    console.log("Interrupted pack, remote conflict resolution and refreshed Review passed.");
    const waiting = await save(closed);
    assert.equal(core.handle({ type: "discussion.close", discussionId: closed }).status, "accepted");
    await core.cleanUpStorage();
    assert.ok(existsSync(waiting));
    core.close();
    const previous = new Store(join(fixture, "remote.sqlite"));
    previous.cleanup.saveOverride(projectId, { branches: "24h" });
    previous.setClosedAt(closed, new Date(Date.now() - 25 * 3600000).toISOString());
    previous.close();
    core = open();
    await core.cleanUpStorage();
    assert.equal(existsSync(waiting), false);
    assert.match((await client.review(item(closed).branch!.slice("octave/".length))).patch, /result.txt/);
    console.log("Project snapshot cleanup delay and retention of unmerged remote work passed.");
    const checkout = client.checkout;
    core.handle({ type: "runner.prefer", projectId, mode: "implementation", runner });
    let attempts = 0;
    client.checkout = async () => {
      attempts++;
      throw new RunnerSetupError("Check the selected commit and the runner checkout before retrying.");
    };
    try {
      const blocked = launch("blocked-checkout", null);
      await until(blocked, () => item(blocked).status === "blocked");
      assert.equal(item(blocked).issue?.code, "remote-setup");
      assert.match(item(blocked).issue!.message, /checkout/);
      assert.equal(attempts, 1);
    } finally {
      client.checkout = checkout;
    }
    console.log("Remote Implementation setup recovery, retry, skipped setup, test output and isolated edits passed.");
  } finally {
    client.delivery = deliver;
    core.close();
    await agents.close();
  }
});
