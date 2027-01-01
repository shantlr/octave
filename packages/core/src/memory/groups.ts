import type { MemoryItem } from "./contract.ts";
import type { WorkState } from "./lifecycle/progress.ts";

/** Which part of the knowledge a record belongs to. Worked out whenever it is read, so a merge or a revert changes no record. */
export type Group = "rule" | "work" | "past" | "dropped";

export type StateOf = (discussionId: string) => WorkState | undefined;

export const isGuidance = ({ kind }: Pick<MemoryItem, "kind">) => kind === "decision" || kind === "preference";

export function groupOf(item: MemoryItem, stateOf: StateOf): Group {
  if (item.place !== undefined) return item.place;
  if (isGuidance(item) && (item.isLasting === true || item.scope.kind === "personal")) return "rule";
  const state = item.origin === undefined ? undefined : stateOf(item.origin);
  return state === "merged" ? "past" : state === "dropped" ? "dropped" : "work";
}

/** Agents would take it for built. A problem is there all the same. */
export const isNeverBuilt = (item: MemoryItem, stateOf: StateOf) => item.kind !== "problem" && groupOf(item, stateOf) === "dropped";
