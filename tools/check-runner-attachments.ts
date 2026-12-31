import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { attachment, withAttachments, type Attachment } from "@octave/contracts";
import { readAttachment } from "../packages/agent-runner/src/attachments.ts";
import { ScriptedAgent } from "../packages/core/src/agent.ts";
import { Core } from "../packages/core/src/core.ts";
import { fixtureIds, scenarios } from "../packages/core/src/scenarios.ts";
import type { AttachmentAnswer, AttachmentPart, RunnerPlace } from "../packages/core/src/runners/command.ts";
import { SshCommands, sshDiscussions } from "../packages/core/src/runners/ssh.ts";
import { runnerAgents, type Turn } from "./runner-agents.ts";
import { runnerCatalog, selections } from "./runner-octave.ts";
import { withVps } from "./vps-fixture.ts";

// Attachments of messages for a runner: through the core, SSH and the worker, to an agent that only opens the paths it reads.
const source = readFileSync(new URL("../packages/core/src/runners/worker.py", import.meta.url), "utf8");
const largest = 25 * 1024 * 1024;

const prompts: string[] = [];
/** Says what it finds under each path that it was given. */
async function play({ prompt, say, sh }: Turn) {
  prompts.push(prompt);
  const found: Record<string, string> = {};
  for (const [, path] of prompt.matchAll(/^Attachment: (".*")$/gm)) {
    const name = JSON.parse(path!) as string;
    found[name] = sh(`test -f '${name}' && sha256sum < '${name}' | cut -d' ' -f1 || echo absent`).trim();
  }
  say(JSON.stringify(found));
}

await withVps(async (fixture) => {
  const { config, directory, restart, admin } = fixture;
  const agents = await runnerAgents(fixture, { play });
  const online = join(directory, "desktop-ssh");
  writeFileSync(online, readFileSync(config));
  const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const command = async (session: string, text: string, host = new SshCommands("fixture", source, { config })) => {
    const id = randomUUID();
    await host.start({ id, session, command: text });
    for (let attempt = 0; attempt < 100; attempt++) {
      const status = await host.status(id);
      if (status && status.state !== "running") {
        assert.equal(status.state, "completed", text);
        return status.events.map((event) => event.text).join("");
      }
      await delay(50);
    }
    throw Error("No outcome for " + text);
  };
  const attached = (name: string, bytes: Buffer) => {
    const file = attachment(randomUUID(), name);
    mkdirSync(join(directory, "attachments", file.id), { recursive: true });
    writeFileSync(join(directory, "attachments", file.id, name), bytes);
    return { ...file, digest: digest(bytes) };
  };
  const repository = join(directory, "sample");
  mkdirSync(repository);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repository, encoding: "utf8" }).trim();
  git("init", "-q");
  git("-c", "user.name=Sample", "-c", "user.email=sample@example.invalid", "commit", "--allow-empty", "-qm", "root");

  let agent: keyof typeof selections = "codex";
  let sent = 0;
  /** What happens to a part instead of a plain delivery. */
  let meddle: ((send: () => Promise<AttachmentAnswer>, part: AttachmentPart) => Promise<AttachmentAnswer>) | undefined;
  const runners = sshDiscussions(async ({ storage }: RunnerPlace) => {
    const client = agents.client({ config: online, storage });
    const attach = client.attach.bind(client);
    client.attach = async (session, part) => {
      sent += Buffer.from(part.bytes ?? "", "base64").length;
      return meddle ? meddle(() => attach(session, part), part) : attach(session, part);
    };
    return client;
  }, (file) => readAttachment(directory, file));
  const open = () => Core.start({
    databasePath: join(directory, "core.sqlite"), implementationFolder: join(directory, "implementations"), projectsFolder: join(directory, "projects"),
    agent: Object.defineProperty(new ScriptedAgent({ script: scenarios.empty.script }), "catalog", { value: runnerCatalog }), scenario: { ...scenarios.empty, projects: scenarios["busy-workspace"].projects }, record() {}, onEvent() {},
    discussionRunners: { ...runners, pollMs: 80 },
  });
  let core = open();
  const view = () => core.handle({ type: "workspace.get" });
  const until = async (check: () => boolean, what: string) => {
    for (let attempt = 0; attempt < 600; attempt++) {
      if (check()) return;
      await delay(80);
    }
    throw Error("Timed out: " + what + " " + JSON.stringify(view().runs.map(({ status, failure, undelivered, outage }) => [status, failure, undelivered, outage])));
  };
  const lastRun = (discussionId: string) => view().runs.filter((run) => run.discussionId === discussionId).at(-1);
  const submit = (discussionId: string, body: string, files: Attachment[]) => {
    const result = core.handle({ type: "message.submit", submissionId: randomUUID(), discussionId, text: withAttachments(body, files), selection: selections[agent] });
    assert.equal(result.status, "accepted");
    return result.runId;
  };
  const statusOf = (runId: string) => view().runs.find((run) => run.id === runId)!;
  const opened = async (runId: string, files: (Attachment & { digest: string })[]) => {
    await until(() => !["streaming", "waiting"].includes(statusOf(runId).status), "the reply");
    assert.equal(statusOf(runId).status, "completed", JSON.stringify(statusOf(runId)));
    const text = view().entries.filter((entry) => entry.runId === runId && entry.role === "agent").map((entry) => entry.text).join("");
    const found = JSON.parse(text) as Record<string, string>;
    for (const { path, digest: expected } of files) assert.equal(found[path], expected, path);
    return found;
  };
  const refused = async (runId: string, name: string, reason: string) => {
    await until(() => statusOf(runId).status === "failed", "the failure");
    assert.equal(statusOf(runId).failure, "attachment-undelivered");
    assert.deepEqual(statusOf(runId).undelivered, { name, reason });
    assert.ok(view().entries.some((entry) => entry.runId === runId && entry.role === "user" && entry.text.includes(name)));
  };
  const projectId = fixtureIds.octave;
  try {
    const inspected = await core.review.read({ type: "repository.inspect", path: repository });
    assert.ok("status" in inspected && inspected.status === "found" && "path" in inspected);
    core.handle({ type: "repositories.save", projectId, paths: [inspected.path] });
    const repositoryId = view().repositories.find((repo) => repo.projectId === projectId)!.id;
    core.handle({ type: "runner.add", name: "Fixture", host: "fixture" });
    const runner = view().runners![0]!.id;
    core.handle({ type: "runner.prefer", projectId, mode: "implementation", runner });
    const discuss = (discussionId: string) => assert.equal(core.handle({ type: "discussion.create", projectId, discussionId, title: discussionId, runner }).status, "accepted");

    const screenshot = attached("Bildschirm „foto“ 1.png", randomBytes(300_000));
    for (const name of ["claude-code", "codex"] as const) {
      agent = name;
      discuss(name);
      const files = [screenshot, attached("largest.bin", randomBytes(largest)), attached("empty.txt", Buffer.alloc(0))];
      await opened(submit(name, "First", files), files);
      const later = attached("later.txt", Buffer.from("later"));
      sent = 0;
      await opened(submit(name, "Follow", [later]), [later]);
      assert.equal(sent, 5, "Only the files of the message are delivered");
      // Nothing is sent again for a file that is still there, and a changed copy is replaced.
      sent = 0;
      await opened(submit(name, "Again", [later]), [later]);
      assert.equal(sent, 0);

      const launched = core.handle({ type: "implementation.launch", launchId: name, repositoryId, baseRef: git("symbolic-ref", "HEAD"), base: git("rev-parse", "HEAD"),
        selection: selections[agent], setupCommand: null, source: { type: "goal", goal: withAttachments("Look at it", [screenshot]), discussionId: null } });
      assert.equal(launched.status, "accepted");
      await until(() => lastRun(launched.discussionId) !== undefined, "the implementation");
      await opened(lastRun(launched.discussionId)!.id, [screenshot]);
      await opened(submit(launched.discussionId, "Follow", [later]), [later]);
      const listed = await core.review.read({ type: "review.files", discussionId: launched.discussionId, repositoryId });
      assert.ok("changes" in listed && !JSON.stringify(listed).includes("attachments"), JSON.stringify(listed));
      const work = view().implementations.find((item) => item.discussionId === launched.discussionId)!;
      const session = work.branch!.slice("octave/".length);
      assert.equal(await command(session, "echo new > tracked && git add -A && git diff --cached --name-only && git reset -q && rm tracked"), "tracked\n");
      assert.equal((await new SshCommands("fixture", source, { config }).review(session)).patch, "");
    }
    console.log("Both agents opened every attachment in brainstorm and implementation, first and later, also with 25 MB.");

    // The file goes away, and comes back.
    const lost = attached("lost.png", Buffer.from("lost"));
    const place = join(directory, "attachments", lost.id);
    renameSync(place, place + ".away");
    let before = prompts.length;
    for (const discussionId of ["codex", "not-started"]) {
      if (discussionId === "not-started") discuss(discussionId);
      await refused(submit(discussionId, "Look", [screenshot, lost]), "lost.png", "missing");
    }
    assert.equal(prompts.length, before);
    // A message without the file goes out, although the history names it.
    await opened(submit("not-started", "Without it", []), []);
    core.close();
    core = open();
    assert.equal(statusOf(view().runs.find((run) => run.failure === "attachment-undelivered")!.id).undelivered?.name, "lost.png");
    renameSync(place + ".away", place);
    await opened(submit("codex", "Look", [screenshot, lost]), [screenshot, lost]);
    console.log("A missing file stops the message, is named, and goes out once it is back.");

    // Offline in the middle, an answer that is lost, a restart of Octave and one of the machine.
    before = prompts.length;
    const broken = attached("broken.bin", randomBytes(largest));
    sent = 0;
    let parts = 0;
    let isOffline = false;
    meddle = async (send, part) => {
      if (part.bytes === undefined) return send();
      parts++;
      if (parts === 2) {
        await send();
        throw new Error("Lost answer");
      }
      if (parts === 4) {
        renameSync(online, online + ".offline");
        isOffline = true;
      }
      return send();
    };
    const run = submit("codex", "Broken", [broken]);
    await until(() => isOffline && statusOf(run).outage?.state === "lost", "the outage");
    core.close();
    restart();
    await agents.connect();
    core = open();
    await until(() => statusOf(run).outage?.state === "lost", "the outage after the restart");
    assert.equal(prompts.length, before);
    writeFileSync(online, readFileSync(config));
    await opened(run, [broken]);
    assert.equal(prompts.length, before + 1);
    // Only the part that never arrived is sent again.
    assert.ok(sent <= largest + 4 * 1024 * 1024, String(sent));
    meddle = undefined;
    core.close();
    core = open();
    await delay(400);
    assert.equal(prompts.length, before + 1);
    console.log("An interrupted attachment goes on where it stopped, and the message is sent once.");

    // A disk that is full before anything, before the attachment, and in the middle of it.
    const small = new SshCommands("fixture", source, { config });
    assert.equal((await small.chooseStorage("/small/octave")).status, "accepted");
    core.saveRunnerStorage(runner, "/small/octave");
    const fill = (megabytes: number) => admin(`dd if=/dev/zero of=/small/filler bs=1M count=${megabytes} 2>/dev/null; true`);
    const free = () => admin("rm -f /small/filler");
    const big = attached("big.bin", randomBytes(20 * 1024 * 1024));
    before = prompts.length;
    discuss("full");
    fill(100);
    await refused(submit("full", "Look", [big]), "big.bin", "refused");
    fill(40);
    await refused(submit("full", "Look", [big]), "big.bin", "full");
    free();
    meddle = async (send, part) => {
      if (part.offset) fill(100);
      return send();
    };
    await refused(submit("full", "Look", [big]), "big.bin", "full");
    meddle = undefined;
    assert.equal(prompts.length, before);
    assert.equal(admin("find /small/octave -name '.part-*'").trim(), "");
    free();
    await opened(submit("full", "Look", [big]), [big]);
    console.log("A full disk stops the message in each phase, and it goes out once there is room.");

    // What a repository can bring along must never lead a file out of the checkout.
    const client = new SshCommands("fixture", source, { config });
    await client.checkout("linked", "linked", repository, git("rev-parse", "HEAD"));
    await command("linked", "mkdir ../outside && ln -s ../outside .octave");
    const part = { attachment: randomUUID(), name: "a.txt", size: 0, digest: digest(Buffer.alloc(0)), brainstorm: false };
    assert.deepEqual(await client.attach("linked", part), { problem: "refused" });
    assert.equal(await command("linked", "ls -A ../outside"), "");
    assert.deepEqual(await client.attach("linked", { ...part, brainstorm: true, name: "ä".repeat(200) }), { problem: "refused" });
    assert.deepEqual(await client.attach("linked", { ...part, brainstorm: true, name: ".gitignore" }), { problem: "refused" });
    assert.deepEqual(await client.attach("linked", { ...part, brainstorm: true }), { received: 0, complete: true });
    console.log("Links and unusable names are refused.");
  } finally {
    core.close();
    await agents.close();
  }
}, "storage");
