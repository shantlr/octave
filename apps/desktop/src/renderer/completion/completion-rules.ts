import { defaultDelivery, type MergePreview } from "@octave/contracts";

export interface Confirmation {
  token: string;
  removesCheckout: boolean;
}

/** `choice` is what the person did with the checkbox. Until then, the setting of the repository counts. */
export function mergeRules(preview: Pick<MergePreview, "delivery" | "token" | "uncommitted" | "blocked">, choice?: boolean, confirmation?: Confirmation) {
  const removesCheckout = choice ?? (preview.delivery ?? defaultDelivery).removesCheckout;
  const automatic = preview.delivery?.mode !== "manual";
  const direct = automatic ? preview.token : null;
  const commit = automatic && !direct ? preview.uncommitted?.commitToken : null;
  return {
    removesCheckout,
    showMerge: automatic,
    showCleanup: !preview.blocked || !!commit,
    direct,
    confirmationNeeded: commit ? { token: commit, removesCheckout } : undefined,
    canConfirm: !!commit && confirmation?.token === commit && confirmation.removesCheckout === removesCheckout,
  };
}
