/** What a person did, what Octave did itself, and what Git shows. An agent, a test or a message is never a witness. */
export type LifecycleEvent =
  | { kind: "launched"; detail: { baseRef: string; base: string } }
  | { kind: "started"; detail: { base: string; branch: string | null } }
  /** Comments on its code were sent. */
  | { kind: "commented"; detail: { count: number; /** What was checked out then. */ heads: string[] } }
  /** Every changed file was marked as viewed. That is no approval. */
  | { kind: "viewed"; detail: { head: string | null; files: number } }
  | { kind: "dropped" | "resumed"; detail: Record<string, never> }
  /** The branch has commits that the destination did not have at that moment. Without this, a later merge cannot be told from a branch that did nothing. */
  | { kind: "ahead"; detail: { tip: string; targetRef: string; target: string; commits: number } }
  /** The commits from before are gone from the branch, and never were in the destination. */
  | { kind: "level"; detail: { tip: string; targetRef: string; target: string } }
  /** `before`: where the destination was while it did not have them. `replaces`: merges that were taken back, whose commits this work does not have any more. */
  | { kind: "merged"; detail: { source: string; targetRef: string; target: string; before: string; replaces?: string[] } }
  /** The destination does not have the commits any more. */
  | { kind: "lost"; detail: { source: string; targetRef: string; target: string } }
  /** The commits are still there, and later ones do the exact opposite. */
  | { kind: "reverted" | "partly-reverted"; detail: { source: string; targetRef: string; target: string; by: string[] } }
  | { kind: "restored"; detail: { source: string; targetRef: string; target: string } };

export type StoredEvent = LifecycleEvent & { id: number; at: string };

export type MergeState = "present" | "partly-reverted" | "reverted" | "lost";

export interface Merge {
  source: string;
  targetRef: string;
  before: string;
  state: MergeState;
  /** The commits that took it back. */
  by: string[];
  /** The work was made anew after it was taken back, for example with an amended commit, and that is merged. */
  isReplaced: boolean;
}

/** Commits that a destination did not have. */
export interface Unmerged {
  tip: string;
  targetRef: string;
  target: string;
}

/** Where the work stands, made from its events and from nothing else. */
export interface Standing {
  hasStarted: boolean;
  isDropped: boolean;
  /** In order. A branch can be merged more than once, each time with newer commits or into another destination. */
  merges: Merge[];
  /** Commits that were seen outside of a destination since the last merge into it, the newest last. One of them can be merged while a newer one is not. */
  seen: Unmerged[];
  review: { kind: "commented" | "viewed"; /** There are commits from after it. */ isOutdated: boolean } | undefined;
}

export function standingOf(events: readonly LifecycleEvent[]): Standing {
  const standing: Standing = { hasStarted: false, isDropped: false, merges: [], seen: [], review: undefined };
  // The same commit can be merged into several destinations, and each of them can take it back.
  const mergeOf = ({ source, targetRef }: { source: string; targetRef: string }) => standing.merges.find((merge) => merge.source === source && merge.targetRef === targetRef);
  const known = new Set<string>();
  /** A commit makes a review outdated once, when it is new, however Octave came to see it. */
  const noteCommit = (commit: string) => {
    if (standing.review && !known.has(commit)) standing.review.isOutdated ||= !reviewSaw(events, commit);
    known.add(commit);
  };
  for (const event of events) {
    switch (event.kind) {
      case "launched":
        break;
      case "started":
        standing.hasStarted = true;
        break;
      case "commented":
      case "viewed":
        standing.review = { kind: event.kind, isOutdated: false };
        break;
      case "dropped":
      case "resumed":
        standing.isDropped = event.kind === "dropped";
        break;
      case "ahead": {
        const { tip, targetRef, target } = event.detail;
        standing.seen.push({ tip, targetRef, target });
        noteCommit(tip);
        break;
      }
      case "level":
        standing.seen = standing.seen.filter(({ targetRef }) => targetRef !== event.detail.targetRef);
        break;
      case "merged": {
        const { source, targetRef, before, replaces = [] } = event.detail;
        const earlier = mergeOf(event.detail);
        standing.merges = [...standing.merges.filter((merge) => merge !== earlier), { source, targetRef, before: earlier?.before ?? before, state: "present", by: [], isReplaced: false }];
        for (const merge of standing.merges) if (merge.targetRef === targetRef && replaces.includes(merge.source)) merge.isReplaced = true;
        // An older commit can have been merged while the branch already had a newer one.
        const index = standing.seen.findIndex((seen) => seen.tip === source && seen.targetRef === targetRef);
        // One that came back says nothing about what was seen since.
        if (index !== -1 || !earlier) standing.seen = standing.seen.filter((seen, at) => seen.targetRef !== targetRef || (index !== -1 && at > index));
        noteCommit(source);
        break;
      }
      case "lost":
      case "reverted":
      case "partly-reverted":
        Object.assign(mergeOf(event.detail)!, { state: event.kind, by: "by" in event.detail ? event.detail.by : [] });
        break;
      case "restored":
        Object.assign(mergeOf(event.detail)!, { state: "present", by: [] });
        break;
    }
  }
  return standing;
}

/** The newest commits that this destination did not have. */
export const unmergedIn = ({ seen }: Standing, targetRef: string) => seen.findLast((commits) => commits.targetRef === targetRef);

/** Octave can notice a commit after the person had looked at it. */
const reviewSaw = (events: readonly LifecycleEvent[], tip: string) => events.some((event) => (event.kind === "viewed" && event.detail.head === tip) || (event.kind === "commented" && event.detail.heads.includes(tip)));
