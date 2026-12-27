import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";
import { git } from "./repository.ts";

/** Build one pristine repository per test file. Each copy owns its index, refs and objects. */
export function repositoryCopies(initialize: (root: string) => void) {
  let seed: string | undefined;
  afterAll(() => {
    if (seed) rmSync(seed, { recursive: true, force: true });
  });
  return (root: string) => {
    if (!seed) {
      const folder = mkdtempSync(join(tmpdir(), "octave-seed-"));
      try {
        initialize(folder);
        seed = folder;
      } catch (error) {
        rmSync(folder, { recursive: true, force: true });
        throw error;
      }
    }
    cpSync(seed, root, { recursive: true, force: false, errorOnExist: true });
    // A copy has different inodes and timestamps. Sparse checkout relies on a current index.
    git(root, "update-index", "--refresh");
    return root;
  };
}
