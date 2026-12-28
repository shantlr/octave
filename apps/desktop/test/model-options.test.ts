import type { AgentCatalog } from "@octave/contracts";
import { expect, test } from "vitest";
import { modelName, modelOptions, nextPinned } from "../src/renderer/model-options.ts";
import { Typeahead } from "../src/renderer/typeahead.ts";

const backend = (id: string, models: string[], status: "available" | "unchecked" | "unavailable" = "available"): AgentCatalog["backends"][number] => ({
  id, name: id.toUpperCase(), kind: "sample", availability: status === "unavailable" ? { status, reason: "not-installed" } : { status }, models: models.map((model) => ({ id: model, name: model, thinkingLevels: [] })), thinkingLevels: [], defaults: { modelId: models[0] ?? null, thinkingId: null },
});
const catalog: AgentCatalog = { backends: [backend("a", ["one", "two"]), backend("b", ["one"]), backend("c", [])] };
const chosen = (backendId: string, modelId: string | null) => ({ backendId, modelId, thinkingId: null });
const show = (pins: [string, string][], value: ReturnType<typeof chosen> | null, from = catalog) => {
  const { pinned, current, groups } = modelOptions(from, pins.map(([backendId, modelId]) => ({ backendId, modelId })), value);
  const text = ({ backendId, name }: { backendId: string; name: string }) => `${backendId}: ${name}`;
  return { pinned: pinned.map(text), current: current && text(current), all: groups.flatMap(({ options }) => options.map(text)) };
};

test("without pins every model is in the list, and the chosen one needs no place of its own", () => {
  expect(show([], chosen("a", "two"))).toEqual({ pinned: [], current: undefined, all: ["a: A default", "a: one", "a: two", "b: B default", "b: one", "c: C"] });
});

test("pins keep their order, and the same name of another provider stays apart", () => {
  expect(show([["b", "one"], ["a", "two"]], chosen("b", "one"))).toEqual({ pinned: ["b: one", "a: two"], current: undefined, all: ["a: A default", "a: one", "b: B default", "c: C"] });
});

test("the chosen model is in view once, also the default of a provider", () => {
  expect(show([["a", "one"]], chosen("a", "two"))).toMatchObject({ current: "a: two", all: ["a: A default", "b: B default", "b: one", "c: C"] });
  // A provider with nothing left gets no empty heading.
  expect(show([["a", "one"]], chosen("c", null))).toMatchObject({ current: "c: C", all: ["a: A default", "a: two", "b: B default", "b: one"] });
});

test("a chosen model that is gone stays in view, and a pin for one waits", () => {
  expect(show([["a", "gone"]], chosen("a", "gone"))).toMatchObject({ pinned: [], current: "a: gone (no longer offered)" });
  expect(show([], chosen("x", null))).toMatchObject({ current: "x: x (no longer offered)" });
  expect(show([], chosen("a", "gone"), { backends: [backend("a", [], "unchecked")] })).toMatchObject({ current: "a: gone" });
});

test("a choice is named by its model, else by its provider", () => {
  expect([chosen("a", "two"), chosen("a", null), chosen("c", null), chosen("x", null), null].map((agent) => modelName(catalog, agent))).toEqual(["two", "one", "C", "x", undefined]);
});

test("the shortcut goes through the pinned models in their order, and past those that cannot be used", () => {
  const next = (pins: [string, string][], value: ReturnType<typeof chosen> | null, from = catalog) => {
    const option = nextPinned(from, modelOptions(from, pins.map(([backendId, modelId]) => ({ backendId, modelId })), null).pinned, value);
    return option && `${option.backendId}: ${option.modelId}`;
  };
  const pins: [string, string][] = [["b", "one"], ["a", "one"], ["a", "two"]];
  expect(next(pins, chosen("b", "one"))).toBe("a: one");
  expect(next(pins, chosen("a", "two"))).toBe("b: one");
  // Not pinned, not chosen, or without a model of its own.
  expect([chosen("c", null), chosen("x", "gone"), null].map((value) => next(pins, value))).toEqual(["b: one", "b: one", "b: one"]);
  // Without a model, the agent uses its default, which is the one on screen.
  expect(next(pins, chosen("a", null))).toBe("a: two");
  const partly = { backends: [backend("a", ["one", "two"]), backend("b", ["one"], "unavailable")] };
  expect(next(pins, chosen("a", "two"), partly)).toBe("a: one");
  expect(next([["a", "one"], ["b", "one"], ["a", "two"]], chosen("b", "one"), partly)).toBe("a: two");
  expect(next([["a", "one"]], chosen("a", "one"))).toBe("a: one");
  expect([next([], null), next([["b", "one"]], null, partly), next([["a", "gone"]], null)]).toEqual([undefined, undefined, undefined]);
});

test("typing goes to the next name that starts with it", () => {
  const names = ["Alpha", undefined, "Beta", "Bravo"];
  const typeahead = new Typeahead();
  expect(typeahead.find("b", 1000, names, 0)).toBe(2);
  expect(typeahead.find("b", 1100, names, 2)).toBe(3);
  expect(typeahead.isTyping(1200)).toBe(true);
  expect(typeahead.isTyping(1700)).toBe(false);
  expect(typeahead.find("b", 2000, names, 3)).toBe(2);
  expect(typeahead.find("r", 2100, names, 2)).toBe(3);
  expect(typeahead.find("x", 3000, names, 3)).toBe(-1);
});
