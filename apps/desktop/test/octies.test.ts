import { expect, test } from "vitest";
import { cronExpressions, runSnapshot, validSchedule, type Library } from "@octave/contracts";
import { applyReply, decide, start } from "../src/renderer/octie-draft.ts";

const model = { backendId: "sample", modelId: "brief", thinkingId: null };
const schedule = { days: [1,3], start: "08:45", end: "10:15", interval: 30 as const };

test("cron windows preserve half hours, selected days and inclusive boundaries", () => {
  expect(cronExpressions(schedule)).toEqual(["45 8,9 * * 1,3", "15 9,10 * * 1,3"]);
  expect(cronExpressions({ ...schedule, interval: 0 })).toEqual(["45 8 * * 1,3"]);
  expect(validSchedule({ ...schedule, days: [] })).toBe(false);
  expect(validSchedule({ ...schedule, end: "07:00" })).toBe(false);
});

test("future launches inherit by field and active runs keep independent settings", () => {
  const template = { ...start(model).draft, model, schedule, name: "Scout", instructions: "Review" };
  const library: Library = { templates: [template], assignments: [
    { projectId: "a", templateId: template.id, overrides: { instructions: "Keep" } },
    { projectId: "b", templateId: template.id, overrides: { model, schedule } },
  ] };
  const active = runSnapshot(library, "a", template.id);
  expect(runSnapshot(library,"c",template.id)).toBeUndefined();
  library.templates[0] = { ...template, model: { ...model, modelId: "detailed" }, name: "Fern", instructions: "Find", schedule: { ...schedule, interval: 60 } };
  expect(active).toMatchObject({ name: "Scout", model, instructions: "Keep", schedule });
  expect(runSnapshot(library,"a",template.id)).toMatchObject({ name: "Fern", model: { modelId: "detailed" }, instructions: "Keep", schedule: { interval: 60 } });
  expect(runSnapshot(library,"b",template.id)).toMatchObject({ name: "Fern", instructions: "Find", model, schedule });
});

test("field scope, conflicting hand edits and undo preserve later work", () => {
  const sent = start(model);
  sent.target = "role";
  const current = structuredClone(sent);
  current.draft.role = "Finder";
  const proposal = applyReply(current, sent, JSON.stringify({ reply: "Updated", changes: { name: "Skip", role: "Reader" } }));
  expect(proposal.draft).toMatchObject({ role: "Finder", name: "" });
  const accepted = decide(proposal,proposal.messages[1]!.changes![0]!,"accept");
  accepted.draft.instructions = "Keep this";
  accepted.draft.role += " of notes";
  const undone = decide(accepted,accepted.messages[1]!.changes![0]!,"undo");
  expect(undone.draft).toMatchObject({ role: "Finder of notes", instructions: "Keep this" });
});
