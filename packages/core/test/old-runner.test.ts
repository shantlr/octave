import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import { ScriptedAgent } from "../src/agent.ts";
import { Core } from "../src/core.ts";
import type { CommandRunner, Status } from "../src/runners/command.ts";
import { fixtureIds, scenarios } from "../src/scenarios.ts";
import { sampleSelection } from "../src/sample-catalog.ts";

test("a message to a run from before the update of its runner waits, and can be taken back", async () => {
  const folder = mkdtempSync(join(tmpdir(), "octave-old-runner-"));
  const databasePath = join(folder, "core.sqlite");
  let state: Status["state"] = "running";
  const host = {
    status: async (_id: string, after = 0) => ({ state, version: "old", events: [{ sequence: 1, text: "Still working." }].filter(({ sequence }) => sequence > after) }),
    runState: () => Promise.reject(new Error("SSH disconnected")),
  } as unknown as CommandRunner;
  const open = () => Core.start({
    databasePath, agent: new ScriptedAgent({ script: scenarios.empty.script }), scenario: { ...scenarios.empty, projects: scenarios["busy-workspace"].projects }, record() {}, onEvent() {},
    discussionRunners: { resolve: () => host, prepare: async () => {}, pollMs: 10 },
  });
  let core = open();
  const view = () => core.handle({ type: "workspace.get" });
  try {
    core.handle({ type: "runner.add", name: "Paris", host: "paris" });
    core.handle({ type: "discussion.create", projectId: fixtureIds.octave, discussionId: "talk", title: "Talk", runner: view().runners![0]!.id });
    const sent = core.handle({ type: "message.submit", submissionId: "first", discussionId: "talk", text: "Start", selection: sampleSelection });
    expect(sent.status).toBe("accepted");
    core.close();
    const db = new DatabaseSync(databasePath);
    db.exec("UPDATE discussion_launches SET kind='worker', confirmed=1");
    db.close();
    core = open();
    await vi.waitFor(() => expect(view().entries.some(({ text }) => text.includes("Still working."))).toBe(true));
    const { id: runId } = view().runs[0]!;
    const steer = (submissionId: string, text: string) => core.handle({ type: "message.steer", discussionId: "talk", runId, submissionId, text, draft: { text: "", commentIds: [] } });
    expect(steer("fix", "Use tabs")).toMatchObject({ status: "accepted", isQueued: true });
    expect(steer("wrong", "Not this")).toMatchObject({ status: "accepted", isQueued: true });
    expect(view().steers.map(({ text, status }) => [text, status])).toEqual([["Use tabs", "queued"], ["Not this", "queued"]]);
    expect(core.handle({ type: "steer.resolve", steerId: "wrong", choice: "discard" })).toMatchObject({ status: "accepted" });
    state = "completed";
    await vi.waitFor(() => expect(view().runs).toHaveLength(2));
    expect(view().entries.filter(({ role }) => role === "user").map(({ text }) => text)).toEqual(["Start", "Use tabs"]);
  } finally {
    core.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
