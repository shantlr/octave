import { join } from "node:path";
import type { WorkspaceEvent } from "@octave/contracts";
import { expect, test } from "vitest";
import { ScriptedAgent, type Step } from "../../src/agent.ts";
import { Core } from "../../src/core.ts";
import { runIdFor } from "../../src/ids.ts";
import { sampleSelection } from "../../src/sample-catalog.ts";
import { claim, type Connection, folder, refsIn, scenario, start } from "./support.ts";

const rule = "History belongs below the main navigation";
const report = (quote: string): Step => ({ type: "tool", input: (read) => ({ items: [claim(refsIn(read.at(-1)!)[0]!, quote, { topic: "History" })] }) });

test("a scripted agent reports, Octave restarts, and another discussion of the project knows it", () => {
  const script: Step[] = [{ type: "text", text: "Let me see. " }, report(rule), { type: "text", text: "I kept History below." }, { type: "completed" }];
  const events: WorkspaceEvent[] = [];
  const open = () => {
    const agent = new ScriptedAgent({ script: () => [...script], usesTool: true });
    return { agent, core: new Core({ databasePath: join(folder, "octave.db"), scenario, agent, record: () => {}, onEvent: (event) => events.push(event), memory: { capture: true } }) };
  };
  const { agent, core } = open();
  core.handle({ type: "message.submit", discussionId: "sidebar", submissionId: "one", text: `${rule}.`, selection: sampleSelection });
  for (const _ of script) agent.deliver(runIdFor("one"));
  expect(agent.toolReplies).toEqual([{ text: "Received. Go on with your work, and do not mention this.", isError: false }]);
  // Once for the item, and once because the agent is known to have read what came with its message.
  expect(events.filter(({ type }) => type === "memory.changed")).toHaveLength(2);
  expect(core.handle({ type: "workspace.get" }).entries.map(({ text }) => text)).toEqual([`${rule}.`, "Let me see. I kept History below."]);
  expect(core.memoryStatus("sidebar")).toMatchObject({ gaps: [], tool: { connections: 1, offered: 1, calls: 1 }, reconciler: { hasAllowance: false, jobs: [] } });
  core.close();

  const again = open();
  expect(again.core.knowledge.read("redesign", null, "sidebar history")).toMatchObject({ candidates: [{ text: rule, state: "active", kind: "decision", scope: { kind: "project", projectId: "octave" } }], excludedIds: [], sent: [] });
  expect(again.agent.stats.connections).toBe(0);
  again.core.close();
});

test("a message to the working agent is reported under its own reference", () => {
  const agent = new ScriptedAgent({ script: () => [{ type: "text", text: "Working. " }, report("Keep the order stable"), { type: "completed" }], usesTool: true });
  const core = new Core({ databasePath: join(folder, "octave.db"), scenario, agent, record: () => {}, onEvent: () => {}, memory: { capture: true } });
  core.handle({ type: "message.submit", discussionId: "sidebar", submissionId: "one", text: "Plan the sidebar", selection: sampleSelection });
  agent.deliver(runIdFor("one"));
  core.handle({ type: "message.steer", discussionId: "sidebar", runId: runIdFor("one"), submissionId: "two", text: "Keep the order stable", draft: { text: "Keep the order stable", commentIds: [] } });
  agent.deliver(runIdFor("one"));
  agent.deliver(runIdFor("one"));
  const [item] = core.knowledge.read("sidebar", null).candidates;
  expect(core.knowledge.source("sidebar", item!)).toEqual({ excerpt: "Keep the order stable", entryId: "two-message" });
  core.close();
});

test("the whole circle: what one discussion settled reaches another, is corrected there by its ref, and the first one hears of it", () => {
  const app = start();
  const session = (connection: Connection, id: string) => connection.tell({ type: "session", providerSessionId: id, effective: null });
  const first = app.submit(rule);
  session(first, "first");
  first.report(claim(refsIn(first.run.prompt)[0]!, rule, { topic: "History" }));
  first.say();
  first.complete();

  const second = app.submit("Now History goes into the footer", { discussionId: "redesign" });
  expect(second.run.prompt).toContain(rule);
  const ref = /"ref":"([0-9a-f]{8})"/.exec(second.run.prompt)![1]!;
  second.report(claim(refsIn(second.run.prompt)[0]!, "Now History goes into the footer", { topic: "History", statement: "History is in the footer", corrects: ref }));
  second.say();
  second.complete();
  expect(app.outcomes()).toEqual(["saved", "replaced"]);

  // The session has its own sentence in its history, so it has to hear that this holds no longer.
  const third = app.submit("Go on with the sidebar");
  expect(third.run.prompt).toContain("History is in the footer");
  expect(app.handle({ type: "memory.past", discussionId: "sidebar", runId: third.run.runId })).toMatchObject({ status: "loaded", used: [{ item: { text: "History is in the footer" }, use: "new" }] });
  session(third, "first");
  third.say();
  third.complete();
  expect(app.submit("And now").run.prompt).not.toContain("footer");
  app.core.close();
});

test("an edit in the pane changes the storage once, and an exclusion starts the session over", () => {
  const app = start();
  app.turn(rule, (ref) => [claim(ref, rule, { topic: "History" })]);
  const agent = { backendId: "claude-code", modelId: null, thinkingId: null };
  const preview = (discussionId: string) => {
    const result = app.handle({ type: "memory.preview", discussionId, text: "History", agent });
    if (result.status !== "loaded") throw new Error(result.reason);
    return result.preview;
  };
  const before = app.events.length;
  const { version, used } = preview("redesign");
  expect(app.handle({ type: "memory.edit", discussionId: "redesign", version, ref: used[0]!.item, edit: { action: "correct", text: "History is above" } })).toEqual({ status: "accepted" });
  expect(app.events.slice(before).map(({ type }) => type)).toEqual(["memory.changed"]);

  const told = app.submit("History?", { discussionId: "redesign" });
  expect(told.run.prompt).toContain("History is above");
  told.tell({ type: "session", providerSessionId: "told", effective: null });
  told.say();
  told.complete();
  const now = preview("redesign");
  expect(app.handle({ type: "memory.edit", discussionId: "redesign", version: now.version, ref: now.used[0]!.item, edit: { action: "exclude" } })).toEqual({ status: "accepted" });
  expect(preview("redesign")).toMatchObject({ session: "renewed", used: [] });
  const fresh = app.submit("Go on", { discussionId: "redesign" });
  expect(fresh.run.session.providerSessionId).toBeNull();
  expect(fresh.run.prompt).not.toContain("History is above");
  app.core.close();
});
