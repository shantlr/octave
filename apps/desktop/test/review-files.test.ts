import type { ChangedFile } from "@octave/contracts";
import { expect, test } from "vitest";
import { levelsOf } from "../src/renderer/file-tree/tree.ts";
import { reviewFiles } from "../src/renderer/review/review-files.ts";

const changed = (path: string, oldPath: string | null = null): ChangedFile => ({
  path, oldPath, status: oldPath ? "renamed" : "changed", version: "v1", viewed: "no",
});

test("original comments follow a rename even if a different file now uses the old name", () => {
  const original = { side: "original", path: "a" } as const;
  const current = { side: "current", path: "a" } as const;
  const { files, pathFor } = reviewFiles([changed("z", "a"), changed("a")], [original, current, { side: "current", path: "z" }]);
  expect(pathFor(original)).toBe("z");
  expect(pathFor(current)).toBe("a");
  expect(files).toMatchObject([{ path: "a", commentCount: 1 }, { path: "z", commentCount: 2 }]);
});

test("unchanged files with comments stay in folder order alongside changes", () => {
  const comment = { side: "current", path: "docs/a" } as const;
  const { files } = reviewFiles([changed("docs/b"), changed("z")], [comment, comment]);
  expect(files).toEqual([
    { path: "z", change: changed("z"), commentCount: 0 },
    { path: "docs/a", change: undefined, commentCount: 2 },
    { path: "docs/b", change: changed("docs/b"), commentCount: 0 },
  ]);
  expect(reviewFiles([], []).files).toEqual([]);
});

test("the deepest folder counts, wherever it is", () => {
  const levels = (...paths: string[]) => levelsOf(reviewFiles(paths.map((path) => changed(path)), []).rootFolder);
  expect(levels()).toBe(0);
  expect(levels("a")).toBe(0);
  expect(levels("a/b/c/d", "e/f", "g")).toBe(3);
});
