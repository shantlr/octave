import { join } from "node:path";
import type { AgentCatalog } from "@octave/contracts";
import { Core } from "@octave/core";
import { fixtureIds, scenarios } from "@octave/core/scenarios";
import { afterEach, expect, test, vi } from "vitest";
import { AcpConnector } from "../../src/connector.ts";
import { FakeClaude } from "./fake-claude.ts";
import { gated, settle, start } from "./stand-in.ts";

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

const discussionId = fixtureIds.diagnostics;
const selection = { backendId: "claude-code", modelId: null, thinkingId: null };
const catalog: AgentCatalog = { backends: [{ id: "claude-code", name: "Claude Code", kind: "live", availability: { status: "available" }, models: [], thinkingLevels: [], defaults: { modelId: null, thinkingId: null } }] };

/**
 * The core and its database, above the real adapter. Claude Code asked in the moment in which B was sent, so it puts B off until A
 * is answered. A window cannot hit that moment on purpose.
 */
async function putOff() {
  const agent = new FakeClaude();
  const { adapter, folder, close: closeAdapter } = await start("claude-code", agent);
  const gate = gated(adapter.stream);
  const connector = new AcpConnector({ folder, source: "replay", start: () => ({ ...adapter, stream: gate.stream }), batchTime: 1 });
  const { submission: _, ...scenario } = scenarios["busy-workspace"];
  const core = Core.start({
    databasePath: join(folder, "octave.db"),
    scenario,
    record: () => {},
    onEvent: () => {},
    agent: { catalog, onCatalogChange() {}, restoreCatalog() {}, refreshCatalog() {}, connect: connector.connect.bind(connector), connectSteerable: connector.connectSteerable.bind(connector) },
  });
  close = () => closeAdapter(async () => (core.close(), connector.closeAll()));
  const workspace = () => core.handle({ type: "workspace.get" });
  const runs = () => workspace().runs.map(({ id, status, usage }) => `${id} ${status} ${usage?.totalTokens ?? "-"}`);
  const transcript = () => workspace().entries.map(({ runId, text }) => `${runId}: ${text}`);

  core.handle({ type: "message.submit", discussionId, submissionId: "A", text: "A", selection });
  const a = await agent.message(1);
  agent.takes(a);
  agent.init();
  agent.usesTool("tool-1");
  await vi.waitFor(() => expect(runs()).toEqual(["run-A streaming -"]));
  await settle();
  gate.shut();
  const answer = agent.asks("tool-1");
  await gate.holds("requires_action");
  expect(core.handle({ type: "message.steer", discussionId, runId: "run-A", submissionId: "B", text: "B", draft: { text: "", commentIds: [] } })).toEqual({ status: "accepted", duplicate: false });
  const b = await agent.message(2);
  gate.open();
  await vi.waitFor(() => expect(runs()).toEqual(["run-A waiting -"]));
  // B said nothing about the request.
  const [request] = workspace().requests;
  core.handle({ type: "request.answer", runId: "run-A", requestId: request!.id, decision: "allow" });
  await answer;
  agent.toolEnds("tool-1");
  agent.says("one");
  return { agent, core, a, b, workspace, runs, transcript };
}

test("a message that Claude reads after its reply is saved as a run of its own, with its own usage", async () => {
  const { agent, a, b, runs, transcript, workspace } = await putOff();
  agent.result([a], 100);
  await vi.waitFor(() => expect(runs()).toEqual(["run-A completed 100"]));
  expect(workspace().steers).toMatchObject([{ id: "B", status: "pending" }]);
  agent.takes(b);
  agent.says("two");
  agent.result([b], 40);
  agent.idle();
  await vi.waitFor(() => expect(runs()).toEqual(["run-A completed 100", "run-B completed 40"]));
  expect(transcript()).toEqual(["run-A: A", "run-A: one", "run-B: B", "run-B: two"]);
  expect(workspace().steers).toEqual([]);
});

test("Stop between two answers starts no second run, and the message comes back", async () => {
  const { agent, core, a, runs, transcript, workspace } = await putOff();
  agent.result([a], 100);
  await vi.waitFor(() => expect(runs()).toEqual(["run-A completed 100"]));
  core.handle({ type: "run.cancel", runId: "run-A" });
  await agent.interrupted();
  agent.idle();
  await vi.waitFor(() => expect(workspace().steers).toMatchObject([{ id: "B", status: "returned" }]));
  expect(runs()).toEqual(["run-A completed 100"]);
  expect(transcript()).toEqual(["run-A: A", "run-A: one"]);
});
