import type { SessionInventory } from "@octave/contracts";
import { expect, test } from "vitest";
import { countOf, describeMatches, explainEmpty, explainMissing, groupsOf, search } from "../src/renderer/inventory/words.ts";

const inventory: SessionInventory = {
  tools: { items: [{ name: "search_sessions", title: "Search sessions", description: "Finds other discussions.", source: "octave" }, { name: "Read", source: "agent" }], gaps: ["built-in-configured"] },
  skills: { items: [{ name: "Brief", description: "Keeps the brief current while you discuss.", source: "octave" }], gaps: [] },
};
const complete: SessionInventory = { ...inventory, tools: { ...inventory.tools, gaps: [] } };

test("a number says when it only covers what is known", () => {
  expect(countOf("tools", inventory.tools)).toBe("Tools · 2 known");
  expect(countOf("skills", inventory.skills)).toBe("Skills · 1");
  expect(countOf("skills", { items: [], gaps: [] })).toBe("Skills · 0");
});

test("an empty list reads differently when it is not complete", () => {
  expect(explainEmpty("skills", { items: [], gaps: [] }, "Codex")).toBe("Codex has no skills in this session.");
  expect(explainEmpty("skills", { items: [], gaps: ["skills-unreported"] }, "Codex")).toBe("No skills are confirmed for this session.");
});

test("nothing that is missing reads like an empty list", () => {
  for (const status of ["not-started", "starting", "unrecorded", "rejected", "failed"] as const) expect(explainMissing(status, "Codex")).not.toMatch(/\bno (tools|skills)\b/i);
});

test("a search covers both categories, names, titles and descriptions", () => {
  const found = (query: string) => Object.values(search(inventory, query)).flat().map(({ name }) => name);
  expect(found("discuss")).toEqual(["search_sessions", "Brief"]);
  expect(found("  SESSIONS search ")).toEqual(["search_sessions"]);
  expect(found("read")).toEqual(["Read"]);
  expect(found("discuss read")).toEqual([]);
});

test("a result names the list that is incomplete", () => {
  expect(describeMatches(0, inventory)).toBe("No matches among known tools and skills. The list of tools is incomplete.");
  expect(describeMatches(1, complete)).toBe("1 match");
  expect(describeMatches(0, complete)).toBe("No matches");
});

test("groups follow the source, and an empty one is left out", () => {
  expect(groupsOf(inventory.tools.items, "Tools · ").map(({ heading }) => heading)).toEqual(["Tools · Octave", "Tools · Built-in"]);
  expect(groupsOf(inventory.skills.items).map(({ heading }) => heading)).toEqual(["Octave"]);
});
