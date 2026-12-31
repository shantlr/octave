import { emptyBrief, readDocument, type Discussion, type HistoryMatch, type Implementation } from "@octave/contracts";
import type { WorkspaceData } from "../workspace-state.ts";
import { brainstormOf } from "../session-families.ts";

/** `Closed` ended in none of the other ways, as far as Octave knows. */
export type Outcome = "Merged" | "Dropped" | "Discussed" | "Closed";
export const outcomeNames: Record<Outcome | "Open", string> = { Merged: "Merged", Dropped: "Dropped", Discussed: "Discussion only", Closed: "Closed", Open: "Open" };

export const historyFilters = ["All", "Merged", "Dropped", "Discussed"] as const;
export type HistoryFilter = (typeof historyFilters)[number];

export interface HistorySession {
  id: string;
  title: string;
  /** Below its discussion, an implementation with the same title is only called that. */
  name: string;
  kind: "discussion" | "implementation" | "thread";
  implementation: Implementation | undefined;
  /** Missing for a thread, and for a discussion whose implementations have outcomes of their own. */
  outcome: Outcome | undefined;
  isOpen: boolean;
}

/** One piece of work: a discussion with everything that came from it, or an implementation without a discussion. */
export interface Work {
  main: HistorySession;
  /** The implementations, oldest first, and then the finished threads. */
  below: HistorySession[];
  /** When the last of its closed sessions was closed. */
  closedAt: string;
  /** Undefined without a brief. */
  goal: string | undefined;
}

type Source = Pick<WorkspaceData, "discussions" | "implementations" | "briefs">;

function outcomeOf({ completion, isDropped }: Implementation): Outcome {
  if (completion?.status === "merged") return "Merged";
  return isDropped ? "Dropped" : "Closed";
}

/** The text below the heading of the goal in an approved brief. The goal of a quick fix has no headings. */
const goalOfScope = ({ scope }: Implementation) => /^## Goal[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(scope.markdown)?.[1] ?? scope.markdown;

/** The first paragraph as one line, without the most common signs of Markdown. */
export function plainLine(text: string) {
  const paragraph = text.trim().split(/\n\s*\n/).find((part) => /[\p{L}\p{N}]/u.test(part)) ?? "";
  return paragraph.replace(/^\s*(?:#{1,6}|[-*+]|\d+[.)]|>)\s+/gm, "").replace(/\[([^\]]+)\]\([^)\s]+\)/g, "$1").replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim();
}

function goalOfBrief(brief: Source["briefs"][string] | undefined) {
  const document = brief?.plan?.outcomes[0]?.document;
  return (document !== undefined && readDocument(emptyBrief, document)?.goal) || brief?.goal;
}

/** Everything in a project with at least one closed session, the latest first. */
export function listWork({ discussions, implementations, briefs }: Source, projectId: string): Work[] {
  const byId = new Map(discussions.map((discussion) => [discussion.id, discussion]));
  const parents = new Map(implementations.map((work) => [work.discussionId, work.planningDiscussionId]));
  const workOf = new Map(implementations.map((work) => [work.discussionId, work]));
  const isListed = ({ closedAt, homeProjectId, linkedProjectIds }: Discussion) => closedAt !== null && (homeProjectId === projectId || linkedProjectIds.includes(projectId));
  const mainOf = (discussion: Discussion) => byId.get(discussion.focus?.mainId ?? brainstormOf(discussion.id, parents) ?? "") ?? discussion;

  const families = Map.groupBy(discussions, mainOf);
  return [...families].filter(([, members]) => members.some(isListed)).map(([main, members]): Work => {
    const others = members.filter((member) => member !== main);
    // The order of the discussions is the one of the sidebar.
    const launched = implementations.flatMap((work) => others.find(({ id }) => id === work.discussionId) ?? []);
    // An unfinished thread is a part of its discussion, and has no row in the sidebar either.
    const threads = others.filter(({ focus, closedAt }) => focus && closedAt !== null);
    const toSession = (discussion: Discussion): HistorySession => {
      const { id, title, closedAt, focus } = discussion;
      const implementation = workOf.get(id);
      const isRepeated = discussion !== main && implementation && title === main.title;
      return {
        id, title, implementation, isOpen: closedAt === null,
        name: isRepeated ? "Implementation" : title,
        kind: implementation ? "implementation" : focus && discussion !== main ? "thread" : "discussion",
        outcome: implementation ? outcomeOf(implementation) : discussion === main && !launched.length ? "Discussed" : undefined,
      };
    };
    const own = workOf.get(main.id);
    return {
      main: toSession(main),
      below: [...launched, ...threads].map(toSession),
      closedAt: [main, ...launched, ...threads].flatMap(({ closedAt }) => closedAt ?? []).sort().at(-1)!,
      goal: plainLine((own ? goalOfScope(own) : goalOfBrief(briefs[main.id])) ?? "") || undefined,
    };
  }).sort((a, b) => b.closedAt.localeCompare(a.closedAt));
}

export const sessionsOf = ({ main, below }: Work) => [main, ...below];

/** What to say about a session. Work that was merged can still be open in the sidebar, so both can be true. */
export function labelsOf({ outcome, isOpen }: HistorySession): (Outcome | "Open")[] {
  const isSettled = outcome === "Merged" || outcome === "Dropped";
  return [...(outcome && (isSettled || !isOpen) ? [outcome] : []), ...(isOpen ? ["Open" as const] : [])];
}

export const passesFilter = (work: Work, filter: HistoryFilter) => filter === "All" || sessionsOf(work).some(({ outcome }) => outcome === filter);

/** The core splits a search in the same way. */
export const wordsIn = (query: string) => query.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

export type Passage = HistoryMatch["passage"];

/** The words consist of letters and digits only, so they need no escaping. */
export function markWords(text: string, words: readonly string[]): Passage {
  if (!words.length) return text === "" ? [] : [{ text, isMatch: false }];
  const longestFirst = [...words].sort((a, b) => b.length - a.length);
  // With one group, every second part is a match.
  return text.split(new RegExp(`(${longestFirst.join("|")})`, "giu")).map((part, index) => ({ text: part, isMatch: index % 2 === 1 })).filter((part) => part.text !== "");
}

const hasWords = (text: string, words: readonly string[]) => words.every((word) => text.toLowerCase().includes(word));

/** Enough for two lines of the timeline. */
const lineLength = 160;

function around(text: string, words: readonly string[]) {
  const first = Math.min(...words.map((word) => text.toLowerCase().indexOf(word)));
  if (first < lineLength / 2) return text;
  const start = text.indexOf(" ", first - lineLength / 2) + 1;
  return "…" + text.slice(Math.min(start, first));
}

export interface Hit {
  passage: Passage;
  /** The message to go to. Missing when only the line below the title matched. */
  entryId: string | undefined;
}

export interface FoundWork {
  work: Work;
  /** By session. One that only matched by its title has none. */
  hits: ReadonlyMap<string, Hit>;
}

/** `lineOf` is what stands below the title of a discussion. */
export function findWork(works: Work[], words: readonly string[], matches: ReadonlyMap<string, HistoryMatch>, lineOf: (work: Work) => string): FoundWork[] {
  return works.flatMap((work) => {
    const hits = new Map<string, Hit>();
    for (const { id } of sessionsOf(work)) {
      const match = matches.get(id);
      if (match) hits.set(id, match);
    }
    const line = lineOf(work);
    if (hasWords(line, words)) hits.set(work.main.id, { passage: markWords(around(line, words), words), entryId: hits.get(work.main.id)?.entryId });
    return hits.size || sessionsOf(work).some(({ title }) => hasWords(title, words)) ? [{ work, hits }] : [];
  });
}

/** Such as 29 December, with the year when it is not this one. */
export function dayOf(iso: string, now = new Date()) {
  const date = new Date(iso);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (date.toDateString() === now.toDateString()) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "long", ...(date.getFullYear() !== now.getFullYear() && { year: "numeric" }) });
}

export const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
