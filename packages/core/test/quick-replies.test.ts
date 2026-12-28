import { expect, test } from "vitest";
import { QuickReplies } from "../src/quick-replies.ts";

const block = '<suggestions>["Oui","Non"]</suggestions>';

test("only reply prose streams at every split of the private block", () => {
  for (let i = 0; i <= block.length; i++) {
    const reader = new QuickReplies();
    expect(reader.read("Continuer ?\n" + block.slice(0, i))).toBe("Continuer ?\n");
    expect(reader.read(block.slice(i) + "\n")).toBe("");
    expect(reader.labels()).toEqual(["Oui", "Non"]);
  }
});

test("fences keep examples visible, even with a shorter fence inside", () => {
  for (const fence of ["````", "~~~~"]) {
    const reader = new QuickReplies();
    const example = [fence + "html", fence.slice(1), block, fence, "x < y\n"].join("\n");
    expect([...example + block].map(c => reader.read(c)).join("")).toBe(example);
    expect(reader.labels()).toEqual(["Oui", "Non"]);
  }
});

test.each(["bad", "[]", '[""]', '[" "]', '["ok",2]', '["ok","ok"]', '["a","b","c","d"]', JSON.stringify(["a\nb"]), JSON.stringify(["x".repeat(81)])])("invalid metadata stays private (%s)", json => {
  const reader = new QuickReplies();
  expect(reader.read("Answer.<suggestions>" + json + "</suggestions>")).toBe("Answer.");
  expect(reader.labels()).toBeUndefined();
});

test("only a complete final block offers choices", () => {
  const reader = new QuickReplies();
  expect(reader.read("Answer.")).toBe("Answer.");
  expect(reader.labels()).toBeUndefined();
  expect(reader.read(block.slice(0, -1))).toBe("");
  expect(reader.labels()).toBeUndefined();
  expect(reader.read(">More prose.")).toBe("More prose.");
  expect(reader.labels()).toBeUndefined();
});

test("later text invalidates the block even in a separate event", () => {
  const reader = new QuickReplies();
  expect(reader.read("Try this.\n" + block)).toBe("Try this.\n");
  expect(reader.read("Another idea." + block)).toBe("Another idea.");
  expect(reader.labels()).toBeUndefined();
});

test("an ordinary trailing less-than sign survives completion", () => {
  const reader = new QuickReplies();
  expect(reader.read("Less than: <") + reader.finish()).toBe("Less than: <");
});
