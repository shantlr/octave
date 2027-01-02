import type { WorkspaceEvent } from "@octave/contracts";
import { expect, test } from "vitest";
import { changesMerge, changesReview } from "../src/renderer/review/relevance.ts";

const workspace = {
  discussions: [
    { id: "own", homeProjectId: "shop", linkedProjectIds: ["depot"] },
    { id: "other", homeProjectId: "garden", linkedProjectIds: [] },
  ],
  repositories: [
    { id: "shop-code", projectId: "shop", path: "/sample/shop" },
    { id: "shop-again", projectId: "garden", path: "/sample/shop" },
    { id: "roses", projectId: "garden", path: "/sample/roses" },
  ],
  implementations: [{ discussionId: "own", repositoryId: "shop-code", sharedRepositoryId: "git-1" }],
} as never;
const review = { comments: [{ id: "comment-1" }] } as never;
const event = (value: object) => ({ sequence: 1, ...value }) as unknown as WorkspaceEvent;
const reloads = (value: object, shown = review) => changesReview(event(value), "own", workspace, shown);
const looks = (value: object) => changesMerge(event(value), "own", workspace);

test("only the own discussion, its projects and its comments reload a review", () => {
  expect(reloads({ type: "discussion.changed", discussion: { id: "own" } })).toBe(true);
  expect(reloads({ type: "discussion.changed", discussion: { id: "other" } })).toBe(false);
  expect(reloads({ type: "code-comment.changed", comment: { discussionId: "own" } })).toBe(true);
  expect(reloads({ type: "code-comment.changed", comment: { discussionId: "other" } })).toBe(false);
  for (const [id, isOwn] of [["shop", true], ["depot", true], ["garden", false]] as const) {
    expect(reloads({ type: "project.changed", project: { id } })).toBe(isOwn);
    expect(reloads({ type: "repositories.changed", projectId: id, repositories: [] })).toBe(isOwn);
  }
  expect(reloads({ type: "comments.removed", commentIds: ["comment-1"] })).toBe(true);
  expect(reloads({ type: "comments.removed", commentIds: ["comment-2"] })).toBe(false);
  // An answer that is still on its way can have any of them.
  expect(changesReview(event({ type: "comments.removed", commentIds: ["comment-2"] }), "own", workspace, undefined)).toBe(true);
  expect(reloads({ type: "entry.appended", discussionId: "own" })).toBe(false);
});

test("work in the same repository looks at the merge again, also from another project or worktree", () => {
  const work = (value: object) => looks({ type: "implementation.changed", implementation: { discussionId: "other", repositoryId: "roses", sharedRepositoryId: "git-2", ...value } });
  expect(work({})).toBe(false);
  expect(work({ discussionId: "own" })).toBe(true);
  expect(work({ repositoryId: "shop-code" })).toBe(true);
  expect(work({ repositoryId: "shop-again" })).toBe(true);
  expect(work({ sharedRepositoryId: "git-1" })).toBe(true);
  expect(looks({ type: "repositories.changed", projectId: "shop", repositories: [] })).toBe(true);
  expect(looks({ type: "repositories.changed", projectId: "garden", repositories: [{ id: "roses", path: "/sample/roses" }] })).toBe(false);
  expect(looks({ type: "repositories.changed", projectId: "garden", repositories: [{ id: "shop-again", path: "/sample/shop" }] })).toBe(true);
  expect(looks({ type: "discussion.changed", discussion: { id: "own" } })).toBe(false);
});
