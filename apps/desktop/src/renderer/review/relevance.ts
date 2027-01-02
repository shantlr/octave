import type { Implementation, ReviewState, WorkspaceEvent, WorkspaceSnapshot } from "@octave/contracts";

type Workspace = Pick<WorkspaceSnapshot, "discussions" | "implementations" | "repositories">;

const projectsOf = (workspace: Workspace, discussionId: string) => {
  const discussion = workspace.discussions.find(({ id }) => id === discussionId);
  return discussion ? [discussion.homeProjectId, ...discussion.linkedProjectIds] : [];
};

/** What the saved part of a review is made from. Without the workspace, nobody can tell, so everything counts. `review` is missing while it loads. */
export function changesReview(event: WorkspaceEvent, discussionId: string, workspace: Workspace | undefined, review: Pick<ReviewState, "comments"> | undefined) {
  switch (event.type) {
    case "discussion.changed":
      return event.discussion.id === discussionId;
    case "code-comment.changed":
      return event.comment.discussionId === discussionId;
    case "comments.removed":
      // The answer on its way can still have them.
      return !review || review.comments.some(({ id }) => event.commentIds.includes(id));
    case "project.changed":
      return !workspace || projectsOf(workspace, discussionId).includes(event.project.id);
    case "repositories.changed":
      return !workspace || projectsOf(workspace, discussionId).includes(event.projectId);
    default:
      return false;
  }
}

/** Another merge in the same repository moves the destination, also when it came from another project or another worktree. */
export function changesMerge(event: WorkspaceEvent, discussionId: string, workspace: Workspace | undefined) {
  if (event.type !== "implementation.changed" && event.type !== "repositories.changed") return false;
  const own = workspace?.implementations.find((implementation) => implementation.discussionId === discussionId);
  if (!workspace || !own) return true;
  const pathOf = (repositoryId: string) => workspace.repositories.find(({ id }) => id === repositoryId)?.path;
  const path = pathOf(own.repositoryId);
  if (event.type === "repositories.changed") {
    return projectsOf(workspace, discussionId).includes(event.projectId) || event.repositories.some((repository) => repository.id === own.repositoryId || repository.path === path);
  }
  const { implementation: other } = event;
  return isShared(own, other) || (path !== undefined && pathOf(other.repositoryId) === path);
}

const isShared = (one: Implementation, other: Implementation) =>
  one.discussionId === other.discussionId || one.repositoryId === other.repositoryId || (!!one.sharedRepositoryId && one.sharedRepositoryId === other.sharedRepositoryId);
