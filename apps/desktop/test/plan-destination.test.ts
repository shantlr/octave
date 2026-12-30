import type { FeatureBranch, Plan } from "@octave/contracts";
import { expect, test } from "vitest";
import { findNameProblem, suggestName } from "../src/renderer/brief/branch-name.ts";
import { plannedBranch, sharedStart } from "../src/renderer/implementation/launch-branches.ts";

const branches = ["main", "feature/composer"].map((name) => ({ ref: `refs/heads/${name}`, name, commit: `at-${name}`, subject: name, committedAt: "", isCurrent: name === "main", canReceive: true }));
const plan = (branch: string, kind?: "new" | "existing"): Plan => ({ branch, outcomes: [], ...(kind && { destination: { kind, repositoryId: "shop" } }) });
const feature = (merge: FeatureBranch["merge"] = null): FeatureBranch => ({ id: "d", repositoryId: "shop", ref: "refs/heads/feature/editor", merge });
const editor = "refs/heads/feature/editor";

test("the editor says why a new branch cannot have a name", () => {
  expect(findNameProblem("feature/editor", branches)).toBeUndefined();
  expect(findNameProblem("feature//editor", branches)).toBe("Enter a valid branch name.");
  expect(findNameProblem("feature/composer", branches)).toBe("Already exists. Use existing or choose another name.");
  expect(findNameProblem("feature", branches)).toContain("beside feature/composer");
  expect(findNameProblem("feature/editor", branches.slice(1))).toContain("no local branch main");
});

test("a plan without a suggestion gets a name from the title of its discussion", () => {
  expect(suggestName("Composer: improvements & AI edits, part 2")).toBe("feature/composer-improvements-ai-edits");
  expect(suggestName("???")).toBe("feature/work");
});

test("a Handoff starts from the shared branch until it is in main", () => {
  const main = "refs/heads/main";
  expect(plannedBranch(plan("feature/editor", "new"), undefined)).toEqual({ ref: editor, isShared: true, isNew: true, repositoryId: "shop" });
  expect(plannedBranch(plan("feature/editor", "new"), feature())).toMatchObject({ ref: editor, isNew: false });
  expect(plannedBranch(plan("feature/editor", "new"), feature({ status: "failed", issue: null }))).toMatchObject({ ref: editor });
  expect(plannedBranch(plan("feature/editor", "new"), feature({ status: "merged", issue: null }))).toEqual({ ref: main, isShared: false, isNew: false, repositoryId: undefined });
});

test("the first Handoff starts a new branch at main, and never takes over one with its name", () => {
  const isNew = plannedBranch(plan("feature/editor", "new"), undefined);
  expect(sharedStart(isNew, branches)).toMatchObject({ launch: { baseRef: editor, targetRef: editor, base: "at-main" } });
  expect(sharedStart({ ...isNew, ref: "refs/heads/feature/composer" }, branches)).toMatchObject({ problem: expect.stringContaining("already exists") });
  const existing = plannedBranch(plan("feature/composer", "existing"), undefined);
  expect(sharedStart(existing, branches)).toMatchObject({ launch: { base: "at-feature/composer" } });
  expect(sharedStart(existing, branches.slice(0, 1))).toEqual({ problem: "The local branch feature/composer is not available." });
});
