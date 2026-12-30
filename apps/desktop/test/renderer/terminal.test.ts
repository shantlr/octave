import type { TerminalSpace, TerminalTab } from "@octave/contracts/terminal";
import type { Terminal } from "@xterm/headless";
import headless from "@xterm/headless";
import { expect, test } from "vitest";
import { draftOf, emptyForm, formOf, previewOf } from "../../src/renderer/terminal/command-form.ts";
import { parseEnvLines, titleOf } from "../../src/renderer/terminal/env-file.ts";
import { findLinks } from "../../src/renderer/terminal/links.ts";
import { nextLine, type LineTab } from "../../src/renderer/terminal/line-tabs.ts";
import { describeRunning, receive, useTerminalStore, withStarting } from "../../src/renderer/terminal/store.ts";
import { dragTab, giveWay, moveId, restingBoxes } from "../../src/renderer/terminal/tab-drag.ts";

const tab = (id: string, more: Partial<TerminalTab> = {}): TerminalTab => ({ id, commandId: null, name: id, command: null, status: "idle", code: null, programs: [], port: null, isEnding: false, ...more });
const space = (discussionId: string, tabs: TerminalTab[], repositoryId = "repo"): TerminalSpace => ({ discussionId, repositoryId, repositoryName: repositoryId, tabs });

test("a held tab stays inside of the line, and its neighbors give way at their middle", () => {
  const boxes = [{ left: 0, width: 50 }, { left: 53, width: 100 }, { left: 156, width: 60 }];
  expect(dragTab(boxes, 0, 40)).toEqual({ moved: 40, to: 0 });
  expect(dragTab(boxes, 0, 60)).toEqual({ moved: 60, to: 1 });
  expect(dragTab(boxes, 0, 900)).toEqual({ moved: 166, to: 2 });
  expect(dragTab(boxes, 2, -900)).toEqual({ moved: -156, to: 0 });
  expect([0, 1, 2].map((index) => giveWay(boxes, 0, 1, index))).toEqual([0, -53, 0]);
  expect([0, 1, 2].map((index) => giveWay(boxes, 2, 0, index))).toEqual([63, 63, 0]);
  expect(moveId(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
  expect(moveId(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
});

test("a closed tab leaves from its place, and never counts as open", () => {
  const show = (line: readonly LineTab[]) => line.map(({ tab: { id }, isShown, isLeaving }) => `${id}${isShown ? "*" : ""}${isLeaving ? "-" : ""}`).join(" ");
  const open = nextLine([], ["a", "b", "c", "d"].map((id) => tab(id)), "b");
  expect(show(open)).toBe("a b* c d");
  // The one in front keeps its color while it leaves.
  const middle = nextLine(open, [tab("a"), tab("d")], "a");
  expect(show(middle)).toBe("a* b*- c- d");
  expect(show(nextLine(middle, [tab("d"), tab("e")], "e"))).toBe("a*- b*- c- d e*");
  expect(show(nextLine(middle, [tab("d"), tab("a")], "a"))).toBe("d a* b*- c-");
  expect(show(nextLine(middle, [], undefined))).toBe("a*- b*- c- d-");
  expect(show(nextLine(open, [tab("a"), tab("b"), tab("c"), tab("d"), tab("e")], "e"))).toBe("a b c d e*");
  expect(restingBoxes([50, 100, 60])).toEqual([{ left: 0, width: 50 }, { left: 53, width: 100 }, { left: 156, width: 60 }]);
});

test("lines of a .env file become variables", () => {
  const text = "# Shop\r\nTOKEN=abc=1 # not this\nexport MODE = 'two # words' # but this\nEMPTY=\nURL=\"https://example.com/#top\"\nno variable\n1A=x\n";
  expect(parseEnvLines(text)).toEqual([{ name: "TOKEN", value: "abc=1" }, { name: "MODE", value: "two # words" }, { name: "EMPTY", value: "" }, { name: "URL", value: "https://example.com/#top" }]);
  expect(parseEnvLines("TOKEN")).toEqual([]);
  expect(titleOf("dev:web_app")).toBe("Dev web app");
});

test("a form keeps the options of a port, and leaves out what is empty", () => {
  const form = { ...emptyForm, name: " Dev ", command: "pnpm dev", portText: "5173", variable: "", env: [{ name: "", value: "" }, { name: " TOKEN", value: "x" }] };
  const draft = draftOf(form);
  expect(draft).toEqual({ name: "Dev", command: "pnpm dev", env: [{ name: "TOKEN", value: "x" }], port: { number: 5173, passes: true, variable: "PORT", mode: "default", busy: "ask" } });
  expect(draftOf(formOf({ id: "1", ...draft }))).toEqual(draft);
  expect(draftOf({ ...form, portText: "" }).port).toBeNull();
  expect(previewOf(form)).toContain("PORT=5173");
  expect(previewOf(form)).toContain("pnpm dev");
  expect(previewOf({ ...form, mode: "free" })).not.toContain("5173");
  expect(previewOf({ ...form, env: [{ name: "TOKEN", value: "secret" }] })).not.toContain("secret");
});

test("the tab before a closed one comes to the front, and a started shell keeps its place", () => {
  const state = { ...useTerminalStore.getState(), spaces: [space("one", [tab("a"), tab("b"), tab("c")])], shown: { "one repo": "b" }, starting: { "one repo": ["d"] } };
  expect(receive(state, [space("one", [tab("a"), tab("c")])]).shown).toEqual({ "one repo": "a" });
  expect(receive(state, [space("one", [tab("c")])]).shown).toEqual({ "one repo": "c" });
  expect(receive(state, [space("one", [tab("b"), tab("d")])])).toMatchObject({ shown: { "one repo": "b" }, starting: { "one repo": [] } });
  expect(receive({ ...state, starting: {} }, []).shown).toEqual({ "one repo": undefined });
  expect(withStarting([tab("a", { name: "Shell" })], ["x", "y"]).map(({ name }) => name)).toEqual(["Shell", "Shell 2", "Shell 3"]);
});

test("only what runs is named, with its port", () => {
  const spaces = [space("one", [tab("a"), tab("b", { status: "running", programs: ["node", "vim"] })]), space("one", [tab("c", { commandId: "1", name: "Dev", status: "running", port: 5173 }), tab("d", { commandId: "2", status: "failed", code: 1 })], "docs"), space("two", [tab("e", { commandId: "3", name: "Test", status: "running" })])];
  expect(describeRunning(spaces, ["one"])).toBe("node, vim, Dev :5173");
  expect(describeRunning(spaces, ["one", "two"])).toBe("node, vim, Dev :5173, Test");
  expect(describeRunning(undefined, ["one"])).toBe("");
});

const draw = (text: string, cols = 30) =>
  new Promise<Terminal>((done) => {
    const terminal = new headless.Terminal({ cols, rows: 10, allowProposedApi: true });
    terminal.write(text, () => done(terminal));
  });

test("addresses are found also when they go on in the next line, without what is around them", async () => {
  const long = `https://example.com/${"a".repeat(40)}?b=1`;
  const terminal = await draw(`See (http://localhost:5173/).\r\n\u4f60 ${long}, then\r\nfile:///etc/hosts ftp://x.example https://\r\n`);
  const found = (row: number) => findLinks(terminal as never, row).map(({ text, start, end }) => [text, start.x, start.y, end.x, end.y]);
  expect(found(1)).toEqual([["http://localhost:5173/", 6, 1, 27, 1]]);
  // The first character takes two cells.
  const middle = [[long, 4, 2, (3 + long.length - 1) % 30 + 1, 2 + Math.floor((3 + long.length - 1) / 30)]];
  for (const row of [2, 3, 4]) expect(found(row)).toEqual(middle);
  expect(found(5)).toEqual([]);
});
