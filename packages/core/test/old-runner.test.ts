import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import { ScriptedAgent } from "../src/agent.ts";
import { Core } from "../src/core.ts";
import { RemoteProgram } from "./support/remote-program.ts";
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

test("why an agent did not start is still there after a restart, and its message can go out again", async () => {
  const folder = mkdtempSync(join(tmpdir(), "octave-start-error-"));
  const databasePath = join(folder, "core.sqlite");
  const logged: unknown[] = [];
  let program = new RemoteProgram();
  const open = () => Core.start({
    databasePath, agent: new ScriptedAgent({ script: scenarios.empty.script }), scenario: { ...scenarios.empty, projects: scenarios["busy-workspace"].projects }, record: (...entry) => void logged.push(entry), onEvent() {},
    discussionRunners: { resolve: () => program as unknown as CommandRunner, prepare: async () => {}, pollMs: 5 },
  });
  let core = open();
  const view = () => core.handle({ type: "workspace.get" });
  const send = (submissionId: string) => core.handle({ type: "message.submit", submissionId, discussionId: "talk", text: "Start", selection: sampleSelection });
  const reason = "Sandbox required but unavailable: socat not installed";
  try {
    core.handle({ type: "runner.add", name: "Paris", host: "paris" });
    core.handle({ type: "discussion.create", projectId: fixtureIds.octave, discussionId: "talk", title: "Talk", runner: view().runners![0]!.id });
    expect(send("first").status).toBe("accepted");
    await vi.waitFor(() => expect(program.started).toHaveLength(1));
    program.finish({ type: "failed", code: "start-failed", startError: { reason }, isUnsent: true });
    await vi.waitFor(() => expect(view().runs[0]).toMatchObject({ status: "failed", failure: "start-failed", startError: { reason } }));
    core.close();
    core = open();
    expect(view().runs[0]).toMatchObject({ startError: { reason } });
    expect(view().entries.map(({ role, text }) => [role, text])).toEqual([["user", "Start"]]);
    program = new RemoteProgram();
    expect(send("second").status).toBe("accepted");
    await vi.waitFor(() => expect(program.started).toHaveLength(1));
    expect(JSON.stringify(logged)).not.toContain("Sandbox");
  } finally {
    core.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("closing a session removes what its runs left on the runner, and then the old programs", async () => {
  const folder = mkdtempSync(join(tmpdir(), "octave-closed-session-"));
  const program = new RemoteProgram();
  let tidied = 0;
  Object.assign(program, { tidy: async () => (tidied++, []) });
  const core = Core.start({
    databasePath: join(folder, "core.sqlite"), agent: new ScriptedAgent({ script: scenarios.empty.script }), scenario: { ...scenarios.empty, projects: scenarios["busy-workspace"].projects }, record() {}, onEvent() {},
    discussionRunners: { resolve: () => program as unknown as CommandRunner, prepare: async () => {}, pollMs: 5, retryMs: 20 },
  });
  const view = () => core.handle({ type: "workspace.get" });
  try {
    core.handle({ type: "runner.add", name: "Paris", host: "paris" });
    core.handle({ type: "discussion.create", projectId: fixtureIds.octave, discussionId: "talk", title: "Talk", runner: view().runners![0]!.id });
    core.handle({ type: "discussion.create", projectId: fixtureIds.octave, discussionId: "here", title: "Here", runner: "local" });
    core.handle({ type: "message.submit", submissionId: "first", discussionId: "talk", text: "Start", selection: sampleSelection });
    await vi.waitFor(() => expect(program.started).toHaveLength(1));
    program.finish();
    await vi.waitFor(() => expect(view().runs[0]!.status).toBe("completed"));
    await vi.waitFor(() => expect(tidied).toBe(1), { timeout: 3000 });
    expect(core.handle({ type: "discussion.close", discussionId: "here" })).toMatchObject({ status: "accepted" });
    program.disconnect();
    program.tidy = async () => {
      if (!program.isReachable) throw new Error("SSH disconnected");
      tidied++;
      return [];
    };
    expect(core.handle({ type: "discussion.close", discussionId: "talk" })).toMatchObject({ status: "accepted" });
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(tidied).toBe(1);
    program.reconnect();
    await vi.waitFor(() => expect(tidied).toBe(2));
  } finally {
    core.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
