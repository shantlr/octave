import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { OwnedProcesses } from "../src/implementations/owned-processes.ts";
import { briefOf, emptyBrief, renderBrief } from "@octave/contracts";
import { ScriptedAgent } from "../src/agent.ts";
import { Core } from "../src/core.ts";
import { sampleSelection } from "../src/sample-catalog.ts";
import { scenarios, fixtureIds } from "../src/scenarios.ts";
import { eventually } from "./completion/fixture.ts";
import { createRepository, git } from "./support/repository.ts";
import { databasePath } from "./support/database.ts";

test.each(["absent", "unreachable"])("local discussion, Handoff and merge with remote runner %s", async mode => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "local-runner-")));
  const path = createRepository(join(folder, "sample"), { "file.txt": "original" });
  git(path, "config", "user.name", "Sample");
  git(path, "config", "user.email", "sample@example.invalid");
  const projectId = fixtureIds.octave;
  const discussionId = "local-plan";
  let contacted = 0;
  let waiting = "";
  const releases = new Set<string>();
  const agent = new ScriptedAgent({ stepDelay: 1, script(run) {
    if (run.submissionId.startsWith("stop-")) {
      waiting = run.runId;
      return [{ type: "permission", title: "Wait", detail: "Sample", allowed: [], denied: [] }];
    }
    if (run.workspace) {
      expect(readFileSync(join(run.workspace.path, "prepared"), "utf8").trim()).toBe("ready");
      writeFileSync(join(run.workspace.path, "file.txt"), "reviewed");
    }
    if (run.submissionId === "draft") return [{ type: "files", files: {
      "brief/brief.md": "Improve the example",
      "studio/sample/v1/design.json": JSON.stringify({ title: "Local example" }),
      "studio/sample/v1/index.html": "<html><body>Local example</body></html>",
    } }, { type: "completed" }];
    return [{ type: "text", text: "Done" }, { type: "completed" }];
  } });
  function offline(): never { contacted++; throw Error("Runner offline"); }
  const core = Core.start({
    databasePath: databasePath(folder), implementationFolder: join(folder, "implementations"), projectsFolder: join(folder, "projects"),
    agent, scenario: { ...scenarios.empty, projects: scenarios["busy-workspace"].projects },
    ...(mode === "unreachable" && { discussionRunners: { resolve: offline, prepare: offline, pin: offline } }),
    onEvent() {}, record(name, details) {
      if (name === "workspace.released" && details?.implementationId) releases.add(details.implementationId);
    },
  });
  const workspace = () => core.handle({ type: "workspace.get" });
  // The fixture only runs a shell builtin. Model its empty descendant list
  // without requiring a machine-wide process listing in this routing test.
  const processes = vi.spyOn(OwnedProcesses.prototype, "alive").mockResolvedValue([]);
  async function send(id: string, submissionId: string) {
    const result = core.handle({ type: "message.submit", submissionId, discussionId: id, selection: sampleSelection, text: submissionId });
    if (result.status !== "accepted") throw Error(result.reason);
    const stop = submissionId.startsWith("stop-");
    if (stop) {
      await eventually(() => waiting === result.runId, "local connection");
      expect(core.handle({ type: "run.cancel", runId: result.runId }).status).toBe("accepted");
    }
    await eventually(() => workspace().runs.find(r => r.id === result.runId)?.status === (stop ? "cancelled" : "completed"), submissionId);
  }
  try {
    if (mode === "unreachable") {
      core.handle({ type: "runner.add", name: "Offline", host: "offline" });
      expect(workspace().runners).toHaveLength(1);
    }
    await core.review.read({ type: "repository.inspect", path });
    core.handle({ type: "repositories.save", projectId, paths: [path] });
    const repositoryId = workspace().repositories.find(repo => repo.projectId === projectId)!.id;
    core.handle({ type: "discussion.create", projectId, discussionId, title: "Plan" });
    await send(discussionId, "draft");
    await send(discussionId, "stop-discussion");
    await send(discussionId, "follow-discussion");
    const brief = briefOf(workspace().briefs[discussionId] ?? emptyBrief, "brief-1");
    expect(brief.goal).toBe("Improve the example");
    expect(JSON.stringify(workspace().designs)).toContain("Local example");
    const markdown = renderBrief({ discussion: workspace().discussions.find(d => d.id === discussionId)!, projects: workspace().projects, decisions: [], brief });
    expect(core.handle({ type: "brief.approve", discussionId, revisionId: "approved", brief, markdown }).status).toBe("accepted");
    const launched = core.handle({ type: "implementation.launch", launchId: "local", repositoryId, baseRef: "refs/heads/main",
      base: git(path, "rev-parse", "HEAD").trim(), selection: sampleSelection, setupCommand: "echo ready > prepared",
      source: { type: "brief", revisionId: "approved" } });
    if (launched.status !== "accepted") throw Error(launched.reason);
    const id = launched.discussionId;
    const implementation = () => workspace().implementations.find(i => i.discussionId === id)!;
    const released = async () => {
      await eventually(() => {
        const item = implementation();
        if (item.issue || item.status === "setup-failed") throw Error(JSON.stringify([item.issue, item.setup.state, item.setup.exitCode]));
        const { turns, runs } = workspace();
        return releases.has(item.id) && item.status === "started" &&
          turns.some(t => t.discussionId === id && t.state === "finished") &&
          !runs.some(r => r.discussionId === id && !["completed", "cancelled"].includes(r.status));
      }, "local writer");
      releases.clear();
    };
    await released();
    await send(id, "stop-implementation");
    await released();
    await send(id, "follow-implementation");
    await released();
    const changes = await core.review.read({ type: "review.files", discussionId: id, repositoryId });
    expect(changes).toMatchObject({ changes: { files: expect.arrayContaining([expect.objectContaining({ path: "file.txt" })]) } });
    await core.complete({ type: "completion.choose-mode", discussionId: id, mode: "local" });
    const answer = await core.complete({ type: "completion.look", discussionId: id });
    if (!("look" in answer) || answer.look.status !== "open") throw Error("Missing local preview");
    const token = answer.look.preview.uncommitted?.commitToken;
    if (!token) throw Error(JSON.stringify(answer.look.preview.blocked));
    expect(await core.complete({ type: "completion.merge", discussionId: id, operationId: "merge", token, message: "Update example", removesCheckout: false })).toMatchObject({ status: "merged" });
    expect(readFileSync(join(path, "file.txt"), "utf8")).toBe("reviewed");
    expect(contacted).toBe(0);
  } finally {
    core.close();
    await core.settle(5000);
    processes.mockRestore();
    rmSync(folder, { recursive: true, force: true });
  }
}, 30000);
