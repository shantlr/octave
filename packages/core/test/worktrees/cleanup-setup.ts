import { freshFixture } from "./copies.ts";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { Worktrees, WorktreeError, type WorktreeBinding } from "../../src/worktrees/index.ts";
import { type Fixture } from "./fixture.ts";

// Shared by the test files beside it. Each file is a process of its own, so they run at the same time.

// Each test starts many Git processes, and other test files run at the same time.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
export let fixture: Fixture;
export let worktrees: Worktrees;
export let binding: WorktreeBinding;

beforeEach(async () => {
  fixture = freshFixture();
  worktrees = new Worktrees({ root: fixture.root });
  binding = await worktrees.prepare(fixture.request);
});

afterEach(() => {
  worktrees.close();
  fixture.remove();
});

/** With other options. The test closes the ones before. */
export function reopen(options: Omit<ConstructorParameters<typeof Worktrees>[0], "root">) {
  worktrees = new Worktrees({ root: fixture.root, ...options });
}

export const adminFolder = () => join(fixture.repository, ".git", "worktrees", basename(binding.path));
export const removingRoot = () => join(fixture.root, process.platform === "darwin" ? "removing.noindex" : "removing");
export const asideFolder = () => join(removingRoot(), readdirSync(removingRoot())[0]!);
export const write = (name: string, text = "text\n") => writeFileSync(join(binding.path, name), text);

/** The codes that stopped a cleanup. Also proves that the checkout is still there. */
export async function blockersOf() {
  try {
    await worktrees.cleanup(fixture.request);
  } catch (error) {
    if (!(error instanceof WorktreeError) || error.code !== "cleanup-refused") throw error;
    expect(existsSync(binding.path)).toBe(true);
    return error.blockers.map(({ code }) => code);
  }
  return [];
}
