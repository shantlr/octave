import type { PictureResult, WantedPicture } from "@octave/contracts";
import { useCallback, useEffect, useSyncExternalStore } from "react";

/** Pictures of mockups, as the main process takes them. Each is of one exact page, so it is asked for once. */
const known = new Map<string, PictureResult>();
const asked = new Set<string>();
const listeners = new Set<() => void>();

const keyOf = ({ revisionId, digest, device }: WantedPicture) => `${revisionId} ${digest} ${device}`;

async function ask(key: string, wanted: WantedPicture) {
  const result = await window.octave.designs.picture(wanted).catch((): PictureResult => ({ status: "failed" }));
  // Drawn in full before anything makes room for it, so the earlier one stays until then.
  if (result.status === "ready") {
    const image = new Image();
    image.src = result.address;
    await image.decode().catch(() => {});
  }
  known.set(key, result);
  for (const listener of listeners) listener();
}

/** Only this picture. Every other one stays as it is. */
export function retryPicture(wanted: WantedPicture) {
  const key = keyOf(wanted);
  if (known.get(key)?.status !== "failed") return;
  known.delete(key);
  for (const listener of listeners) listener();
  void ask(key, { ...wanted, isRetry: true });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Undefined while it is on its way. */
export function usePicture(wanted: WantedPicture | undefined): PictureResult | undefined {
  const key = wanted && keyOf(wanted);
  useEffect(() => {
    if (!wanted || key === undefined || asked.has(key)) return;
    asked.add(key);
    void ask(key, wanted);
  }, [key]);
  return useSyncExternalStore(subscribe, useCallback(() => (key === undefined ? undefined : known.get(key)), [key]));
}
