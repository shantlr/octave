import { branchNameOf, type BriefRevision } from "@octave/contracts";
import type { StoredImplementation } from "../../implementations/store.ts";
import { unmergedIn, type MergeState, type Standing, type StoredEvent } from "./events.ts";

const short = (commit: string) => commit.slice(0, 7);
const cut = (text: string, length = 120) => (text.length <= length ? text : `${text.slice(0, length - 1).trimEnd()}…`);
export const topicOf = (title: string) => cut(title.replace(/\s+/g, " ").trim()) || "Untitled";

/** What was agreed. Nothing that happens to the code ever changes this. */
export const describeBrief = ({ title, number }: Pick<BriefRevision, "title" | "number">) => `The person approved the brief “${topicOf(title)}” (Ready ${number}). This is what was agreed, and says nothing about what is implemented.`;

/** What became of the work in one repository. No commit of an unfinished branch is named, so the words only change when the standing does. */
export function describeWork({ scope, repositoryName, baseRef }: Pick<StoredImplementation, "scope" | "repositoryName" | "baseRef">, standing: Standing) {
  const about = scope.type === "brief" ? `the approved brief “${topicOf(scope.title)}” (Ready ${scope.number})` : `the quick fix “${topicOf(scope.title)}”`;
  return [`Implementation of ${about} in the repository ${cut(repositoryName, 60)}:`, ...delivery(standing, branchNameOf(baseRef)), ...review(standing), ...(standing.isDropped ? [`The person dropped ${standing.merges.some(({ state }) => state === "present" || state === "partly-reverted") ? "the rest of this work" : "this work"}.`] : []), "This is what Octave last saw."].join(" ");
}

/** Each destination has an outcome of its own. */
function delivery(standing: Standing, base: string): string[] {
  const merged = [...new Set(standing.merges.map(({ targetRef }) => targetRef))];
  const waiting = [...new Set(standing.seen.map(({ targetRef }) => targetRef))].filter((targetRef) => !merged.includes(targetRef));
  if (merged.length > 0) return [...merged.flatMap((targetRef, index) => describeMerges(standing, targetRef, index === 0 ? "it" : "It")), ...waiting.map((targetRef) => `${branchNameOf(targetRef)} does not have its commits.`)];
  // Other commits can bring the same content, so missing commits alone are no proof that nothing was merged.
  if (waiting.length > 0) return [`it has commits that ${waiting.map(branchNameOf).join(" and ")} ${waiting.length === 1 ? "does" : "do"} not have, so Octave knows of no merge. A squash or a rebase would look the same.`];
  return [standing.hasStarted ? `an agent has started on it. No commit of it was seen, and nothing of it is known to be in ${base}.` : "it was launched, and no agent has started on it."];
}

function describeMerges(standing: Standing, targetRef: string, it: string): string[] {
  const merges = standing.merges.filter((merge) => merge.targetRef === targetRef && !merge.isReplaced);
  const latest = merges.at(-1)!;
  const name = branchNameOf(targetRef);
  const inForce = merges.filter(({ state }) => state === "present");
  const newer = unmergedIn(standing, targetRef) ? [`Newer commits of it are not in ${name}.`] : [];
  // Merges of one branch belong together, so one that was taken back leaves a part of the work.
  if (merges.length > 1 && inForce.length < merges.length && merges.some(({ state }) => state !== "reverted" && state !== "lost")) return [`${it} was merged into ${name} in several steps, and a part of it was taken back later.`, ...newer];
  const words: Record<MergeState, string> = {
    present: `${it} is merged into ${name}. Git shows commit ${short(latest.source)} there.`,
    "partly-reverted": `${it} was merged into ${name} with commit ${short(latest.source)}, and a part of it was reverted later by ${latest.by.map(short).slice(0, 3).join(", ")}.`,
    reverted: `${it} was merged into ${name} with commit ${short(latest.source)}, and reverted later by ${latest.by.map(short).slice(0, 3).join(", ")}. ${name} does not have the change now.`,
    lost: `${it} was merged into ${name}, but ${name} does not have commit ${short(latest.source)} any more.`,
  };
  return [words[latest.state], ...newer];
}

function review({ review: last }: Standing): string[] {
  if (!last) return [];
  const words = last.kind === "commented" ? "The person sent comments on its code" : "The person marked all of its changed files as viewed, which is no approval";
  return [`${words}${last.isOutdated ? ", before its latest commits" : ""}.`];
}

/** Older evidence stays in the records. */
const maxLines = 12;

/** The evidence itself, for a person who asks where a statement comes from. */
export function listEvidence(events: readonly StoredEvent[]) {
  const lines = events.map((event) => `${event.at.slice(0, 16).replace("T", " ")} UTC · ${nameEvent(event)}`);
  return [...(lines.length > maxLines ? [`${lines.length - maxLines} earlier`] : []), ...lines.slice(-maxLines)].join("\n");
}

function nameEvent(event: StoredEvent) {
  switch (event.kind) {
    case "launched":
      return `Launched from ${branchNameOf(event.detail.baseRef)} at ${short(event.detail.base)}`;
    case "started":
      return `An agent got the scope, on a branch from ${short(event.detail.base)}`;
    case "commented":
      return `${event.detail.count === 1 ? "One comment" : `${event.detail.count} comments`} on the code sent`;
    case "viewed":
      return `All ${event.detail.files} changed files marked as viewed`;
    case "dropped":
      return "Dropped";
    case "resumed":
      return "Taken up again";
    case "ahead":
      return `Git: ${short(event.detail.tip)} is not in ${branchNameOf(event.detail.targetRef)} at ${short(event.detail.target)}`;
    case "level":
      return `Git: the branch has no commits of its own any more`;
    case "merged":
      return `Git: ${short(event.detail.source)} is in ${branchNameOf(event.detail.targetRef)} at ${short(event.detail.target)}`;
    case "lost":
      return `Git: ${short(event.detail.source)} is not in ${branchNameOf(event.detail.targetRef)} at ${short(event.detail.target)} any more`;
    case "reverted":
      return `Git: ${event.detail.by.map(short).join(", ")} does the exact opposite of the change`;
    case "partly-reverted":
      return `Git: ${event.detail.by.map(short).join(", ")} does the exact opposite of a part of the change`;
    case "restored":
      return `Git: the change is in ${branchNameOf(event.detail.targetRef)} again`;
  }
}
