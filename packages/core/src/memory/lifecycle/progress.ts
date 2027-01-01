import { standingOf, type LifecycleEvent } from "./events.ts";

/** Where work stands, as far as it decides about knowledge. `open` also covers work that has not started. */
export type WorkState = "open" | "merged" | "dropped";

export interface Approval {
  id: string;
  number: number;
  title: string;
  approvedAt: string;
  /** Which brief of a plan it approves. Missing where the discussion had only one. */
  outcomeId: string | null;
  /** The states of the work that started from it. */
  works: readonly WorkState[];
}

/** What a merge brought is in the code, whatever the person did with the rest. */
export function workStateOf(events: readonly LifecycleEvent[]): WorkState {
  const { merges, isDropped } = standingOf(events);
  if (merges.some(({ state }) => state === "present" || state === "partly-reverted")) return "merged";
  return isDropped ? "dropped" : "open";
}

const plain = (title: string) => title.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * The approvals of each brief, oldest first. A brief of a plan has an ID. Without one, another title tells two briefs apart once
 * the older one was launched, because before that the person only changed the draft.
 */
export function briefsOf<Item extends Approval>(approvals: readonly Item[], originals: ReadonlyMap<string, string> = new Map()): Item[][] {
  const briefs: { key: string | null; approvals: Item[] }[] = [];
  for (const approval of approvals) {
    const key = approval.outcomeId ?? originals.get(approval.id) ?? null;
    const isSame = ({ key: other, approvals: earlier }: (typeof briefs)[number]) => {
      if (key !== null || other !== null) return key === other;
      const last = earlier.at(-1)!;
      return last.works.length === 0 || plain(last.title) === plain(approval.title);
    };
    const brief = briefs.findLast(isSame);
    if (brief) brief.approvals.push(approval);
    else briefs.push({ key, approvals: [approval] });
  }
  return briefs.map(({ approvals: own }) => own);
}

/** The whole discussion: open while one of its briefs is, and merged once one of the others is. Undefined before the first approval. */
export function progressOf(approvals: readonly Approval[], plan: { outcomeIds: ReadonlySet<string>; originals: ReadonlyMap<string, string> } | undefined): WorkState | undefined {
  const states = briefsOf(approvals, plan?.originals).flatMap((brief): WorkState[] => {
    const works = brief.flatMap(({ works: own }) => own);
    // An approved brief that left the plan before its launch can never start.
    const { outcomeId } = brief.at(-1)!;
    if (works.length === 0) return plan && !(outcomeId !== null && plan.outcomeIds.has(outcomeId)) && !brief.some(({ id }) => plan.originals.has(id)) ? [] : ["open"];
    // Its latest version was not launched yet.
    if (brief.at(-1)!.works.length === 0 || works.includes("open")) return ["open"];
    return [works.includes("merged") ? "merged" : "dropped"];
  });
  if (states.length === 0) return approvals.length === 0 ? undefined : "open";
  if (states.includes("open")) return "open";
  return states.includes("merged") ? "merged" : "dropped";
}
