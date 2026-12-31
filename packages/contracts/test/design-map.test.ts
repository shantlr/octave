import { expect, test } from "vitest";
import { findDifferences, isPartSame, isRedesigned, parseAbout, parseFlows, parseMap, withAccount, type OutlinePart, type PageOutline } from "../src/index.ts";

const step = { name: "Buy", order: 1, action: "", change: "" };

test("a step can branch off, and a wrong one does not take the others with it", () => {
  expect(parseFlows([{ name: "Buy", order: 2, after: "./studio/cart/v1", via: "Card declined" }])).toEqual([{ name: "Buy", order: 2, action: "", change: "", after: "cart", via: "Card declined" }]);
  expect(parseFlows([{ ...step, after: "../secret", via: 3 }])).toEqual([step]);
  for (const flows of [undefined, [], "Buy", [{ name: "Buy" }], [{ ...step, name: " " }]]) expect(parseFlows(flows)).toBeUndefined();
  expect(parseFlows([{ name: "Other" }, { ...step, action: null }, { ...step, order: 3 }])).toEqual([step]);
});

test("whatever is wrong about a screen is left out", () => {
  expect(parseAbout({ title: "Cart" })).toBeUndefined();
  expect(parseAbout({ screen: " Cart\n", purpose: 3, device: "watch", review: { changes: [{ text: "One" }, "two", { part: "Total", text: "" }], ideas: ["a", "b", "c"], redesign: "yes" } }))
    .toEqual({ screen: "Cart", review: { changes: [{ part: "", text: "One" }], ideas: ["a", "b"] } });
});

test("a question needs something to choose from, and advice has to be one of the options", () => {
  const question = (value: object) => parseAbout({ review: { question: value } })!.review!.question;
  expect(question({ text: "Which?", options: ["A"] })).toBeUndefined();
  expect(question({ text: "Which?", options: ["A", "A", "B"], preferred: "C", reason: "Better" })).toEqual({ text: "Which?", options: ["A", "B"] });
  expect(question({ text: "Which?", options: ["A", "B"], preferred: "B", reason: "Better" })).toEqual({ text: "Which?", options: ["A", "B"], preferred: "B", reason: "Better" });
});

test("planned screens need a place in a flow, and each is there once", () => {
  const screen = { id: "receipt", title: "Receipt", flows: [step] };
  expect(parseMap({ planned: [screen, { ...screen, title: "Again" }, { id: "x", title: "No flow" }, { id: "../y", title: "Y", flows: [step] }, null] })).toEqual({ planned: [screen] });
  expect(parseMap({ planned: [] })).toEqual({ planned: [] });
  for (const value of [null, [], {}, { planned: "none" }]) expect(parseMap(value)).toBeUndefined();
});

test("accounts of several replies collect, and the same reply only has its last one", () => {
  const review = (title: string) => ({ title, changes: [], ideas: [] });
  const one = withAccount([], review("One"), "r1");
  const again = withAccount(one, review("One, corrected"), "r1");
  expect(withAccount(again, review("Two"), "r2").map(({ title }) => title)).toEqual(["One, corrected", "Two"]);
  expect(withAccount(again, undefined, "r2")).toEqual(again);
});

const look = { colors: "black", text: "16", spacing: "8", edges: "0" };
let y = 0;
const part = (kind: OutlinePart["kind"], name: string, more: Partial<OutlinePart> = {}): OutlinePart => {
  y += 40;
  return { kind, role: kind === "control" ? "Button" : "Text", name, state: "", look, selector: `#${name.replaceAll(" ", "-")}`, box: { x: 0, y, width: 100, height: 30 }, inside: null, ...more };
};
const texts = (before: PageOutline, after: PageOutline, told: string[] = [], isRedesign = false) => findDifferences(before, after, told, isRedesign).differences.map(({ text }) => text);

test("everything that nobody mentioned is found, and nothing that was", () => {
  const before = [part("heading", "Orders"), part("control", "Search"), part("control", "Export"), part("text", "Three open")];
  const after = [before[0]!, { ...before[2]!, state: "menu" }, { ...before[3]!, look: { ...look, colors: "red" } }, part("control", "Filter")];
  expect(texts(before, before)).toEqual([]);
  expect(texts(before, after)).toEqual(["“Search” is gone", "“Export” works differently", "“Filter” is new", "Colors of “Three open” changed"]);
  expect(texts(before, after, ["Filter", "The search is gone, and so on"])).toEqual(["“Export” works differently", "Colors of “Three open” changed"]);
});

test("a redesigned screen only lists what disappeared or works differently", () => {
  const before = [part("heading", "Orders"), part("control", "Search"), part("control", "Open"), part("text", "Three open")];
  const after = [{ ...before[0]!, selector: "#new", look: { ...look, colors: "red", spacing: "20" } }, part("text", "Nothing alike"), { ...before[2]!, selector: "#there", look: { ...look, edges: "9" } }, part("control", "Archive")];
  expect(texts(before, after, [], true)).toEqual(["“Search” is gone"]);
  expect(isRedesigned(before, before)).toBe(false);
  expect(isRedesigned(before, [part("heading", "Other"), part("text", "Words"), before[2]!])).toBe(true);
});

test("a named part stands for what is in it, except for a control that went away", () => {
  const region = part("region", "Schedule");
  const inside = (kind: OutlinePart["kind"], name: string) => part(kind, name, { inside: 0 });
  const before = [region, inside("text", "Weekly"), inside("control", "Pause")];
  const after = [region, inside("text", "Monday"), inside("text", "Tuesday")];
  expect(texts(before, after, ["Schedule", "Click the days"])).toEqual(["“Pause” is gone"]);
  expect(isPartSame(before, before, "schedule")).toBe(true);
  expect(isPartSame(before, after, "Schedule")).toBe(false);
  expect(isPartSame(before, after, "Nowhere")).toBeUndefined();
});
