import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PromptPlace } from "@octave/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ScriptedAgent } from "../src/agent.ts";
import { Core } from "../src/core.ts";
import { fixtureIds, scenarios } from "../src/scenarios.ts";
import { databasePath } from "./support/database.ts";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-prompts-"));
});
afterEach(() => rmSync(folder, { recursive: true }));

const { octave, oes, diagnostics, checkout } = fixtureIds;
const places: PromptPlace[] = [octave, oes].flatMap((projectId): PromptPlace[] => [
  { type: "discussion", projectId },
  { type: "implementation", projectId },
  { type: "idea", projectId },
  { type: "quick-fix", projectId, discussionId: null },
  { type: "quick-fix", projectId, discussionId: diagnostics },
  { type: "quick-fix", projectId, discussionId: checkout },
]);

function start() {
  const scenario = scenarios["busy-workspace"];
  const core = Core.start({ databasePath: databasePath(folder), scenario, agent: new ScriptedAgent({ script: scenario.script }), record: () => {}, onEvent: () => {} });
  return {
    core,
    save: (place: PromptPlace, text: string) => core.handle({ type: "prompt.save", place, text }),
    read: (place: PromptPlace) => core.handle({ type: "prompt.get", place }),
    draft: (discussionId: string) => core.handle({ type: "draft.get", discussionId }),
  };
}

test("each project, kind and session keeps its own prompt across a restart", () => {
  const first = start();
  places.forEach((place, index) => {
    first.save(place, "Earlier");
    expect(first.save(place, `Text ${index}`)).toEqual({ status: "saved" });
  });
  first.save(places[1]!, "");
  first.core.close();

  const again = start();
  places.forEach((place, index) => expect(again.read(place)).toEqual({ status: "loaded", text: index === 1 ? "" : `Text ${index}` }));
  again.core.close();
});

test("a prompt moves into a session at once, and newer words stay where they are", () => {
  const { core, save, read, draft } = start();
  const [place] = places as [PromptPlace];
  save(place, "First");
  expect(core.handle({ type: "prompt.move", place, discussionId: "unknown", text: "First" })).toEqual({ status: "rejected", reason: "unknown-discussion" });
  expect(read(place)).toMatchObject({ text: "First" });
  core.handle({ type: "prompt.move", place, discussionId: diagnostics, text: "First" });
  expect(read(place)).toMatchObject({ text: "" });
  expect(draft(diagnostics)).toEqual({ status: "loaded", text: "First" });

  save(place, "First, and newer");
  core.handle({ type: "prompt.move", place, discussionId: diagnostics, text: "First" });
  expect(read(place)).toMatchObject({ text: "First, and newer" });
  core.close();
});

test("a place that does not exist keeps nothing, and files in a prompt are still in use", () => {
  const { core, save, draft } = start();
  expect(save({ type: "discussion", projectId: "unknown" }, "x")).toEqual({ status: "rejected", reason: "unknown-project" });
  expect(save({ type: "quick-fix", projectId: octave, discussionId: "unknown" }, "x")).toEqual({ status: "rejected", reason: "unknown-discussion" });
  expect(draft("unknown")).toEqual({ status: "rejected", reason: "unknown-discussion" });
  const id = "00000000-0000-4000-8000-000000000001";
  save(places[2]!, `Look\nAttachment: .octave/attachments/${id}/a.png`);
  expect(core.referencedAttachments()).toContain(id);
  core.close();
});
