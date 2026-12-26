import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Core, sampleSelection, ScriptedAgent, type Step } from "../packages/core/src/index.ts";
import type { MemoryEdit } from "../packages/core/src/memory/contract.ts";

// The way of a decision through the memory, with made-up projects, a scripted agent and a profile that is deleted at the end.
// Nothing leaves this computer.
const folder = mkdtempSync(join(tmpdir(), "octave-memory-demo-"));
const project = (id: string, name: string) => ({ id, name, color: "#000", agentOverride: null });
const discussion = (id: string, homeProjectId: string) => ({ id, title: id, homeProjectId, linkedProjectIds: [], closedAt: null, agent: null, isTitleProvisional: false });
const scenario = { projects: [project("octave", "Octave"), project("garden", "Garden")], discussions: [discussion("sidebar", "octave"), discussion("redesign", "octave"), discussion("roses", "garden")], script: () => [] };

let claim: Record<string, unknown> = {};
const script = (): Step[] => [
  { type: "tool", input: (read) => ({ items: [{ message: /m-[0-9a-f]{10}/.exec(read.at(-1)!)![0], ...claim }] }) },
  { type: "text", text: "Understood." },
  { type: "completed" },
];
const agent = new ScriptedAgent({ script, usesTool: true });
const open = () => new Core({ databasePath: join(folder, "octave.db"), scenario, agent, record: () => {}, onEvent: () => {}, memory: { capture: true } });
let core = open();

const show = (title: string, value?: unknown) => console.log(`\n${title}${value === undefined ? "" : `\n${JSON.stringify(value, null, 2)}`}`);
const list = (discussionId: string, query = "history") => {
  const { candidates } = core.knowledge.read(discussionId, null, query);
  console.log(candidates.length === 0 ? `  ${discussionId}: nothing` : candidates.map(({ state, kind, text }) => `  ${discussionId}: [${state} ${kind}] ${text}`).join("\n"));
};
function say(submissionId: string, text: string, report: Record<string, unknown>) {
  claim = report;
  console.log(`\nPerson, in "sidebar": ${text}`);
  core.handle({ type: "message.submit", discussionId: "sidebar", submissionId, text, selection: sampleSelection });
  for (const _ of script()) agent.deliver(`run-${submissionId}`);
}
function edit(change: MemoryEdit) {
  const { version, candidates } = core.knowledge.read("redesign", null, "history");
  const item = candidates.find(({ state }) => state === "active")!;
  console.log(`\nPerson, by hand: ${change.action} → ${core.knowledge.edit("redesign", version, { id: item.id, revision: item.revision }, change)}`);
}

try {
  const doubt = "I am not sure we need History in the sidebar";
  say("one", doubt, { quote: doubt, kind: "proposal", status: "tentative", topic: "History", statement: "History may not be needed in the sidebar" });
  list("redesign");
  const later = "Keep History accessible, but less prominent";
  say("two", later, { quote: later, kind: "decision", status: "settled", topic: "History", statement: later, corrects: "History may not be needed in the sidebar" });
  list("redesign");
  list("roses");

  core.close();
  core = open();
  show("After a restart, what another discussion of the project gets (a MemoryFrame):", core.knowledge.read("redesign", null, "sidebar history"));
  edit({ action: "correct", text: "History is a quiet link at the bottom" });
  list("sidebar");
  edit({ action: "undo" });
  list("sidebar");
  show("What it cost, in counts:", core.memoryStatus("sidebar"));
} finally {
  core.close();
  rmSync(folder, { recursive: true });
}
