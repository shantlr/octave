import { defaultDelivery, type MergePreview } from "@octave/contracts";

export interface Confirmation {
  token: string;
  removesCheckout: boolean;
}

type Shown = Pick<MergePreview, "delivery" | "token" | "uncommitted" | "blocked" | "method">;

/** `choice` is what the person did with the checkbox. Until then, the setting of the repository counts. */
export function mergeRules(preview: Shown, choice?: boolean, confirmation?: Confirmation) {
  const removesCheckout = choice ?? (preview.delivery ?? defaultDelivery).removesCheckout;
  const automatic = preview.delivery?.mode !== "manual";
  const isSquash = preview.method === "squash";
  const ready = automatic ? preview.token : null;
  const commit = automatic && !ready ? preview.uncommitted?.commitToken : null;
  // The message of a squash is always looked at first.
  const asks = isSquash ? (ready ?? commit) : commit;
  return {
    removesCheckout,
    showMerge: automatic,
    showCleanup: !preview.blocked || !!commit,
    isSquash,
    direct: isSquash ? null : ready,
    confirmationNeeded: asks ? { token: asks, removesCheckout } : undefined,
    canConfirm: !!asks && confirmation?.token === asks && confirmation.removesCheckout === removesCheckout,
  };
}
