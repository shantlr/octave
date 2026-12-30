import { expect, test } from "vitest";
import { areasOf } from "../src/renderer/completion/file-areas.ts";

const shown = (paths: string[]) => areasOf(paths).map(({ name, files }) => [name, ...files.map((file) => `${file.folder}|${file.name}`)]);

test("an area is at most two folders, and its files have the rest of their paths", () => {
  expect(shown(["packages/core/src/a/b.ts", "tools/check.ts", "packages/core/index.ts", "packages/readme.md"])).toEqual([
    ["packages", "|readme.md"],
    ["packages/core", "|index.ts", "src/a/|b.ts"],
    ["tools", "|check.ts"],
  ]);
});

test("files at the root come last, in an area of their own", () => {
  expect(shown(["a.txt", "zoo/b.txt", ".env.sample"])).toEqual([["zoo", "|b.txt"], ["", "|.env.sample", "|a.txt"]]);
});

test("a repository inside of this one keeps its slash", () => {
  expect(shown(["nested/", "one/two/three/nested/"])).toEqual([["one/two", "three/|nested/"], ["", "|nested/"]]);
});

test("spaces and repeated names stay as they are", () => {
  expect(shown(["a b/c d/ e.txt", "a b/c d/a b/ e.txt"])).toEqual([["a b/c d", "| e.txt", "a b/| e.txt"]]);
  expect(areasOf([])).toEqual([]);
});
