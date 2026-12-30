import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyBrief, offeredAgents, type AgentSelection, type CoreCommand, type WorkspaceEvent } from "@octave/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ScriptedAgent } from "../src/agent.ts";
import { Core } from "../src/core.ts";
import { sampleSelection } from "../src/sample-catalog.ts";
import { scenarios } from "../src/scenarios.ts";
import { databasePath } from "./support/database.ts";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-agent-settings-"));
});
afterEach(() => rmSync(folder, { recursive: true }));

const plain: AgentSelection = { backendId: "sample-plain", modelId: null, thinkingId: null };
const detailed: AgentSelection = { backendId: "sample", modelId: "sample-detailed", thinkingId: "high" };

function start() {
  const events: WorkspaceEvent[] = [];
  const agent = new ScriptedAgent({ script: scenarios.empty.script });
  const core = Core.start({ databasePath: databasePath(folder), scenario: scenarios.empty, agent, record: () => {}, onEvent: (event) => events.push(event) });
  const handle = <Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>) => core.handle(command);
  const workspace = () => handle({ type: "workspace.get" });
  return {
    core, agent, events, handle, workspace,
    turn: (backendId: string, isEnabled: boolean) => handle({ type: "agent.set-enabled", backendId, isEnabled }),
    offered: () => offeredAgents(workspace().catalog).map(({ id }) => id),
    agentOf: (id: string) => workspace().discussions.find((discussion) => discussion.id === id)?.agent,
    submit: (discussionId: string, submissionId: string, selection: AgentSelection) => handle({ type: "message.submit", discussionId, submissionId, text: "Hello", selection }),
  };
}

const project = (projectId: string, override: AgentSelection | null | undefined = undefined) =>
  ({ type: "project.create", projectId, discussionId: `${projectId}-first`, name: projectId, color: "#6d5bd0", agentOverride: override === undefined ? null : { selection: override } }) as const;

test("the choice survives a new check and a restart, and turning it on again restores the agent", () => {
  const first = start();
  expect(first.offered()).toEqual(["sample", "sample-plain"]);
  expect(first.turn("sample-plain", false)).toEqual({ status: "accepted" });
  expect(first.offered()).toEqual(["sample"]);
  // What an agent reports about itself never turns it on again.
  first.agent.setAvailable("sample-plain", false);
  first.agent.setAvailable("sample-plain", true);
  expect(first.events.at(-1)).toMatchObject({ type: "catalog.changed" });
  expect(first.offered()).toEqual(["sample"]);
  first.core.close();

  const second = start();
  expect(second.offered()).toEqual(["sample"]);
  second.turn("sample-plain", true);
  expect(second.offered()).toEqual(["sample", "sample-plain"]);
  expect(JSON.stringify(second.workspace().catalog)).not.toContain("isOff");
  expect(second.turn("nobody", false)).toEqual({ status: "rejected", reason: "unknown-agent" });
  second.core.close();
});

test("turning off the default resets it, and every discussion that followed it keeps its agent", () => {
  const { core, events, handle, workspace, turn, agentOf } = start();
  handle({ type: "default-agent.save", agent: detailed });
  handle(project("inherits"));
  handle(project("overrides", detailed));
  handle(project("asks", null));
  handle(project("other", plain));
  handle({ type: "discussion.create", discussionId: "closed", projectId: "inherits" });
  handle({ type: "discussion.close", discussionId: "closed" });
  events.length = 0;

  turn("sample", false);
  expect(workspace().defaultAgent).toBeNull();
  expect(["inherits-first", "closed", "overrides-first"].map(agentOf)).toEqual([detailed, detailed, detailed]);
  // These never had it.
  expect(["asks-first", "other-first"].map(agentOf)).toEqual([null, null]);
  // A window that follows the events ends up with the same.
  expect(events.map(({ type }) => type).toSorted()).toEqual(["catalog.changed", "default-agent.changed", "discussion.changed", "discussion.changed", "discussion.changed"]);
  // The project keeps its own setting for the time after.
  expect(workspace().projects.find(({ id }) => id === "overrides")?.agentOverride).toEqual({ selection: detailed });

  turn("sample", true);
  expect(workspace().defaultAgent).toBeNull();
  expect(agentOf("inherits-first")).toEqual(detailed);
  core.close();
});

test("turning off another agent leaves the default and the discussions alone", () => {
  const { core, handle, workspace, turn, agentOf } = start();
  handle({ type: "default-agent.save", agent: detailed });
  handle(project("p"));
  turn("sample-plain", false);
  expect(workspace().defaultAgent).toEqual(detailed);
  expect(agentOf("p-first")).toBeNull();
  core.close();
});

test("an agent that is off gets nothing new and cannot become the default, while its discussions stay readable", () => {
  const { core, agent, handle, workspace, turn, submit } = start();
  handle(project("p"));
  expect(submit("p-first", "one", sampleSelection)).toMatchObject({ status: "accepted" });
  turn("sample", false);
  turn("sample-plain", false);
  // The reply under way goes on.
  while (workspace().runs[0]!.status === "streaming") agent.deliver(workspace().runs[0]!.id);
  expect(workspace().runs[0]?.status).toBe("completed");
  expect(workspace().entries.map(({ role }) => role)).toContain("agent");

  expect(submit("p-first", "two", sampleSelection)).toEqual({ status: "rejected", reason: "agent-off" });
  expect(handle({ type: "brief.draft", discussionId: "p-first", draftId: "draft", selection: sampleSelection, brief: emptyBrief })).toMatchObject({ status: "rejected", problem: { reason: "agent-off" } });
  expect(handle({ type: "default-agent.save", agent: sampleSelection })).toEqual({ status: "rejected", reason: "agent-off" });
  turn("sample", true);
  expect(submit("p-first", "two", sampleSelection)).toMatchObject({ status: "accepted" });
  core.close();
});
