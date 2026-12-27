import type { MergePreview } from "@octave/contracts";

export interface CleanupChoice {
  version: string;
  consent?: boolean;
  removesCheckout: boolean;
}

export function cleanupFor({ ignored, delivery }: Pick<MergePreview, "ignored" | "delivery">, choice?: CleanupChoice) {
  // A preference can remove rebuildable files. Personal files always require consent for this exact list.
  const removesCheckout = ignored !== null && (choice?.version === ignored.version
    ? choice.removesCheckout
    : delivery?.removesCheckout === true);
  return { removesCheckout, ignoredVersion: removesCheckout && (!ignored.personalCount || (choice?.version === ignored.version && choice.consent)) ? ignored.version : null };
}

export interface Confirmation {
  token: string;
  cleanup: ReturnType<typeof cleanupFor>;
}

export function mergeRules(preview: Pick<MergePreview, "delivery" | "token" | "uncommitted" | "ignored" | "blocked">, choice?: CleanupChoice, confirmation?: Confirmation) {
  const cleanup = cleanupFor(preview, choice);
  const automatic = preview.delivery?.mode !== "manual";
  const direct = automatic ? preview.token : null;
  const commit = automatic && !direct ? preview.uncommitted?.commitToken : null;
  const canConfirm = !!commit && confirmation?.token === commit &&
    confirmation.cleanup.removesCheckout === cleanup.removesCheckout &&
    confirmation.cleanup.ignoredVersion === cleanup.ignoredVersion;
  return {
    cleanup,
    showMerge: automatic,
    showCleanup: !!preview.ignored && (!preview.blocked || !!commit),
    direct,
    confirmationNeeded: commit ? { token: commit, cleanup } : undefined,
    canConfirm,
  };
}
