/** On its own, so that what a window uses does not lead to the rest of the adapter. */
export const backendIds = ["claude-code", "codex"] as const;
export type BackendId = (typeof backendIds)[number];
