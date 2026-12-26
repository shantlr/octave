/**
 * The integration example for M4-B: how a host with the worktrees of M4-A gives the terminal what it needs.
 * `main.ts` beside it shows the wiring of the window.
 */
import type { ImplementationKey, Worktrees } from "../../../../packages/core/src/worktrees/index.ts";
import type { ResolveImplementationWorkspace, Terminals, TerminalUse } from "../../src/main/terminal/index.ts";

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

export const isBusy = ({ foreground, background }: TerminalUse) => foreground !== null || background > 0;

/** An idle shell is stopped without a question. For a program, the person decides. */
export async function cleanUp({ worktrees, terminals, key, confirm }: { worktrees: Worktrees; terminals: Terminals; key: ImplementationKey; confirm: (use: TerminalUse) => Promise<boolean> }) {
  const use = await terminals.useOf(key);
  if (use && isBusy(use) && !(await confirm(use))) return "kept";
  const release = await terminals.holdClosed(key);
  try {
    await worktrees.cleanup(key);
    return "removed";
  } finally {
    release();
  }
}
