import type { ImplementationKey, Worktrees } from "../../../../packages/core/src/worktrees/index.ts";
import type { ResolveImplementationWorkspace } from "../../src/main/terminal/index.ts";

/** Asks M4-A on every call. `keyOf` comes from the implementation records of the host. */
export function createResolver(worktrees: Worktrees, keyOf: (discussionId: string) => ImplementationKey | undefined): ResolveImplementationWorkspace {
  return async (discussionId) => {
    const key = keyOf(discussionId);
    if (!key) return { status: "unavailable", code: "no-implementation", message: "This discussion has no implementation yet." };
    const { state, binding, issue } = await worktrees.inspect(key);
    if (state === "ready") return { status: "ready", binding };
    return { status: "unavailable", code: issue?.code ?? state, message: issue?.message ?? "This checkout is not ready.", implementationId: key.implementationId };
  };
}
