import type { TerminalPlaceAnswer, TerminalPlaceQuestion } from "@octave/contracts/terminal";
import type { Implementations } from "./implementations/implementations.ts";
import type { Store } from "./store.ts";

/**
 * Where the terminal of a discussion works: an implementation in its own checkout, and everything else in the person's
 * own folder. It looks each time, because a checkout can be gone, and a repository can have left the project.
 */
export async function findTerminalPlace({ store, implementations }: { store: Store; implementations: Implementations }, { discussionId, repositoryId }: TerminalPlaceQuestion): Promise<TerminalPlaceAnswer> {
  const discussion = store.findDiscussion(discussionId);
  if (!discussion) return { status: "unavailable", code: "unknown-discussion", message: "This discussion does not exist any more." };
  const { title } = discussion;
  const implementation = implementations.find(discussionId);
  const known = implementation ? store.review.findRepository(implementation.repositoryId) : store.review.repositories(discussion.homeProjectId).find(({ id }) => id === repositoryId);
  if (!known || known.id !== repositoryId) return { status: "unavailable", code: "unknown-repository", title, message: "This repository is not part of the project any more." };
  const repository = { name: known.name, path: known.path };
  const refuse = (code: string, message: string): TerminalPlaceAnswer => ({ status: "unavailable", code, message, title, repository });
  if (discussion.closedAt !== null) return refuse("closed", "This discussion is closed. Open it again to use its terminal.");
  if (!implementation) return { status: "ready", title, repository, checkout: null };

  const access = implementations.accessTo(implementation);
  if (access && implementation.branch !== null) {
    // A person may work there while an agent does, and also when nobody knows whether one still does.
    const { state, binding } = await access.worktrees.inspect(access.key).catch(() => ({ state: "blocked" as const, binding: undefined }));
    if (state === "ready") return { status: "ready", title, repository, checkout: { path: binding.path, branch: binding.branch, commonDir: binding.repository.commonDir } };
  }
  const workspace = await implementations.resolve(discussionId);
  if (workspace.status === "unavailable" && workspace.reason === "blocked") return refuse(workspace.code, workspace.message);
  return refuse("not-prepared", "The checkout of this implementation is not ready yet. Try again in a moment.");
}
