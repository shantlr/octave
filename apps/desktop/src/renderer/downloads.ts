import type { SessionFile } from "@octave/contracts";
import { useCallback, useSyncExternalStore } from "react";

export type DownloadState = { status: "saving" } | { status: "saved" } | { status: "failed"; error: string };

/**
 * Every download of this window, by its file. One from a runner can take minutes, and the person can select another file or close
 * the pane meanwhile. So the button finds it again, and a failure waits until somebody sees it.
 */
const states = new Map<string, DownloadState>();
const watchers = new Map<string, Set<() => void>>();

function change(key: string, state: DownloadState | undefined) {
  if (state) states.set(key, state);
  else states.delete(key);
  watchers.get(key)?.forEach((notify) => notify());
}

function watch(key: string, notify: () => void) {
  const all = watchers.get(key) ?? new Set();
  watchers.set(key, all.add(notify));
  return () => {
    all.delete(notify);
    if (all.size > 0) return;
    watchers.delete(key);
    // It was seen, so it does not come back with the file.
    if (states.get(key)?.status !== "saving") states.delete(key);
  };
}

async function start(file: SessionFile, key: string) {
  if (states.get(key)?.status === "saving") return;
  change(key, { status: "saving" });
  const result = await window.octave.sessionFile(file, "download").catch(() => ({ error: "Could not save this file." }));
  if ("error" in result) change(key, { status: "failed", error: result.error });
  else change(key, "saved" in result && result.saved && watchers.has(key) ? { status: "saved" } : undefined);
}

export function useDownload(file: SessionFile) {
  // The same file once it turned out that its image is not the saved one.
  const key = JSON.stringify({ ...file, image: undefined });
  const state = useSyncExternalStore(useCallback((notify) => watch(key, notify), [key]), () => states.get(key));
  return {
    state,
    start: () => start(file, key),
    cancel: () => window.octave.sessionFile(file, "cancel"),
  };
}
