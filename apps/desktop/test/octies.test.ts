import { expect, test } from "vitest";
import { nextOctieTime, octieScopes, cronExpressions, runSnapshot, validSchedule, type Library } from "@octave/contracts";
import { applyReply, decide, readSource, start } from "../src/renderer/octie-draft.ts";

const model = { backendId: "sample", modelId: "brief", thinkingId: null };
const schedule = { days: [1,3], start: "08:45", end: "10:15", interval: 30 as const };

test("source retrieval keeps early constraints and rejects a failed older page", async () => {
  let fail = true;
  const bridge = {
    async getHistory(id:string,before:number|null) {
      expect(id).toBe("source");
      if (before && fail) return {status:"unavailable"};
      return {status:"loaded",page:{entries:[{role:"user",text:before ? "Only garden notes" : "x".repeat(51000)}],older:before ? null : 1}};
    }
  } as unknown as Parameters<typeof readSource>[1];
  await expect(readSource("source",bridge)).rejects.toThrow();
  fail = false;
  expect(await readSource("source",bridge)).toMatch(/^user: Only garden notes/);
});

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

test("schedule changes start strictly in the future", () => {
  const after = new Date(2026,0,5,9).getTime();
  const daily = { ...schedule, days:[0,1,2,3,4,5,6], interval:0 as const, start:"08:00" };
  expect(nextOctieTime(daily,after)).toBe(new Date(2026,0,6,8).getTime());
  expect(nextOctieTime(schedule,after)).toBe(new Date(2026,0,5,9,15).getTime());
});

test("global preparation includes every project while independent inputs stay separate", () => {
  const template = { ...start(model).draft, model, schedule, name: "Scout", instructions: "Review" };
  const global = { templateId:template.id, projects:["a","b"], runner:"remote", combined:false, overrides:{ instructions:"Across" } };
  const library = { templates:[template], assignments:[{ projectId:"a", templateId:template.id, overrides:{} }], globals:[global] };
  const scopes = octieScopes(library, () => "local");
  expect(new Set(scopes.map(s => s.key)).size).toBe(3);
  expect(scopes.map(s => [s.runner,s.projects,s.prepare,s.template.instructions])).toEqual([
    ["local",["a"],["a"],"Review"],["remote",["a"],["a","b"],"Across"],["remote",["b"],["a","b"],"Across"]
  ]);
  global.combined = true;
  expect(octieScopes(library, () => "local").map(s => s.projects)).toEqual([["a"],["a","b"]]);
});
