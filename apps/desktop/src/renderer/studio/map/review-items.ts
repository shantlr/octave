import { findDifferences, findPart, isPartSame, isRedesigned, type DesignRevision, type NamedChanges, type OutlineBox, type PageOutline, type PlannedScreen, type ScreenQuestion } from "@octave/contracts";
import type { Designs } from "../studio-state.ts";
import { versionsOf, type MapModel, type MapScreen } from "./map-model.ts";

/** One exact page. */
export interface PageRef {
  revisionId: string;
  digest: string | null;
}
export const pageOf = ({ id, studio }: DesignRevision): PageRef => ({ revisionId: id, digest: studio?.digest ?? null });
const isSamePage = (one: PageRef, other: PageRef) => one.revisionId === other.revisionId && one.digest === other.digest;

/** A version that is new to the person. */
export interface FreshVersion {
  page: PageRef;
  /** The page as it was last reviewed. Missing for one that has none. */
  before?: PageRef;
  /** What agents told since then. */
  named: NamedChanges[];
}

/** Everything about one screen that a review goes through. */
export interface ReviewItem {
  screenId: string;
  fresh: FreshVersion[];
  /** Still without an answer. */
  question?: ScreenQuestion;
  /** Several versions, and none of them was chosen. */
  isChoice: boolean;
}

export interface Answer {
  screenId: string;
  screen: string;
  option: string;
}

/** The version that goes on, until it is sent. */
export interface Pick {
  screen: string;
  revisionId: string;
}

export interface ReplyParts {
  /** By the words of the question. */
  answers?: Readonly<Record<string, Answer | undefined>> | undefined;
  /** By screen. */
  picks?: Readonly<Record<string, Pick | undefined>> | undefined;
  /** Planned screens that the person wants to see next, by screen. */
  drafts?: Readonly<Record<string, string | undefined>> | undefined;
}

/** What someone sees when it was reviewed before: that page, or the newest one of the same line that was reviewed. */
function freshVersion({ reviewed }: Designs, revision: DesignRevision, isMain: boolean, screen: MapScreen): FreshVersion | undefined {
  if (revision.isSetAside) return undefined;
  const page = pageOf(revision);
  const own = reviewed.find(({ revisionId }) => revisionId === revision.id);
  if (own && own.digest === page.digest) return undefined;
  const earlier = reviewed.filter(({ directionId, number }) => directionId === revision.directionId && number < revision.number).sort((a, b) => b.number - a.number)[0];
  // Another line that took over is compared with what stood there before.
  const other = isMain ? reviewed.filter(({ directionId }) => directionId === screen.id && directionId !== revision.directionId).sort((a, b) => b.number - a.number)[0] : undefined;
  const before = own ?? earlier ?? other;
  return { page, ...(before && { before: { revisionId: before.revisionId, digest: before.digest } }), named: revision.named ?? [] };
}

/** What a stop is about. Reviewing it on the way changes nothing there, and only a version that is newer than that takes its place. */
export const withNewer = (stop: readonly FreshVersion[] = [], live: readonly FreshVersion[] = []): FreshVersion[] => [
  ...stop.map((version) => live.find(({ page }) => page.revisionId === version.page.revisionId) ?? version),
  ...live.filter(({ page }) => !stop.some((version) => version.page.revisionId === page.revisionId)),
];

/** By screen, in the order of the flows. */
export function reviewItems(model: MapModel, designs: Designs, { answers = {}, picks = {} }: ReplyParts): ReviewItem[] {
  return model.screens.flatMap((screen): ReviewItem[] => {
    if (screen.isContext) return [];
    const versions = versionsOf(screen).filter((revision) => !revision.isSetAside);
    if (!screen.planned && versions.length === 0) return [];
    const fresh = versions.flatMap((revision) => freshVersion(designs, revision, revision === screen.main, screen) ?? []);
    const { question } = screen;
    const isOpen = question !== undefined && !designs.answered.has(question.text) && answers[question.text] === undefined;
    const isChoice = versions.length > 1 && picks[screen.id] === undefined && !versions.some(({ id }) => designs.approvedIds.has(id));
    if (fresh.length === 0 && !isOpen && !isChoice) return [];
    return [{ screenId: screen.id, fresh, isChoice, ...(isOpen && { question }) }];
  });
}

/** Something on a page that the person can be shown. */
export interface ReviewPoint {
  key: string;
  text: string;
  /** Counts what the agent told. Missing for what nobody mentioned. */
  number?: number;
  /** Which of the two pages has it. */
  on: "before" | "after";
  /** Missing when it is on neither of them. */
  place?: { selector: string; box: OutlineBox };
}

export interface ReviewPoints {
  told: ReviewPoint[];
  untold: ReviewPoint[];
  /** Untold ones that did not fit. */
  more: number;
}

/**
 * All changes of a version since the last review, which can come from several replies. What was changed and then changed back is none.
 * Without the outlines of both pages, only what the agent told is known.
 */
export function pointsOf({ named }: FreshVersion, before: PageOutline | undefined, after: PageOutline | undefined): ReviewPoints {
  const texts = new Set<string>();
  const told = named.flatMap(({ changes }) => changes).toReversed().filter(({ part, text }) => {
    // The newest words about a part stand for it.
    if (texts.has(text) || (before && after && part !== "" && isPartSame(before, after, part) === true)) return false;
    texts.add(text);
    return true;
  }).toReversed().map(({ part, text }, index): ReviewPoint => {
    const now = after && findPart(after, part);
    const earlier = now ? undefined : before && findPart(before, part);
    const found = now ?? earlier;
    return { key: `told ${index} ${text}`, text, number: index + 1, on: earlier ? "before" : "after", ...(found && { place: { selector: found.selector, box: found.box } }) };
  });
  if (!before || !after) return { told, untold: [], more: 0 };
  const words = named.flatMap(({ title = "", reason = "", changes }) => [title, reason, ...changes.flatMap(({ part, text }) => [part, text])]);
  const { differences, more } = findDifferences(before, after, words, named.some(({ isRedesign }) => isRedesign === true) || isRedesigned(before, after));
  return { told, more, untold: differences.map(({ text, on, selector, box }, index) => ({ key: `untold ${index} ${text}`, text, on, place: { selector, box } })) };
}

const count = (number: number, one: string, many = `${one}s`) => `${number} ${number === 1 ? one : many}`;

/** A headline and a sentence about a screen. */
export function wordsOf(item: ReviewItem | undefined): [string, string] | undefined {
  if (!item) return undefined;
  const { fresh: [first], question, isChoice, fresh } = item;
  if (first) {
    const named = fresh.flatMap((version) => version.named);
    const title = named.findLast((account) => account.title)?.title ?? (named.length > 0 ? "Changed" : first.before ? "Changed without a word about it" : "New");
    return [title, [...new Set(named.flatMap(({ reason }) => reason ?? []))].join(" ")];
  }
  if (question) return [question.text, `${question.options.join(" or ")}?`];
  return isChoice ? ["Several versions", "Which one should go on?"] : undefined;
}

/** The one line about a screen. */
export function summaryOf(item: ReviewItem, versions: number, points: ReviewPoints | undefined, isAnswered = false) {
  const changes = points ? points.told.length + points.untold.length + points.more : 0;
  const isNew = item.fresh.length > 0 && item.fresh.every(({ before }) => !before);
  return [
    isAnswered && "Answered",
    changes > 0 ? count(changes, "change") : isNew ? "New" : item.fresh.length > 0 ? "Changed" : "",
    item.isChoice && `${versions} versions to choose from`,
    item.question && "1 question",
  ].filter(Boolean).join(" · ") || "Nothing open";
}

/** New ones first. A question that was left open comes after them. */
export const inReviewOrder = (items: readonly ReviewItem[], skipped: ReadonlySet<string>) => {
  const isLate = ({ fresh, screenId }: ReviewItem) => fresh.length === 0 && skipped.has(screenId);
  return [...items.filter((item) => !isLate(item)), ...items.filter(isLate)];
};

/** Where a review finds the first question that is still open, or several versions to choose from. */
export const firstQuestion = (items: readonly ReviewItem[], skipped: ReadonlySet<string>) => inReviewOrder(items, skipped).find(({ question, isChoice }) => question || isChoice);

export function reviewLabel(items: readonly ReviewItem[]) {
  const fresh = items.filter((item) => item.fresh.length > 0).length;
  if (items.length === 0) return "Nothing new";
  return fresh > 0 ? `Show me what changed · ${count(items.length, "screen")}` : `Go through open questions · ${items.length}`;
}

export { isSamePage };

/** The versions that leave the comparison once a choice is sent. An approved one stays, because only the person takes that back. */
export function leftOut(screen: MapScreen, { revisionId }: Pick, approvedIds: ReadonlySet<string>) {
  return versionsOf(screen).filter((revision) => revision.id !== revisionId && !revision.isSetAside && !approvedIds.has(revision.id));
}

export interface ReplyLine {
  key: string;
  screenId: string;
  /** On its chip. */
  label: string;
  /** For the agent. */
  text: string;
}

/** A retry is about one step, so it says what has to stay. */
function draftWords(name: string, { id, missing, role }: PlannedScreen) {
  if (missing) return { label: `Retry ${name}`, text: `The preview of the screen “${name}” is missing. Write only its page again, in studio/${missing}. Keep the title, role, purpose and flows in its design.json, and change no other screen.` };
  if (role) return { label: `Draft ${name}`, text: `Draw the context screen “${name}” next, in studio/${id}/v1, with "role":"context" and its flows from map.json. It shows how the flow works and proposes no change.` };
  return { label: `Draft ${name}`, text: `Design the planned screen “${name}” next, in studio/${id}/v1.` };
}

/** What goes out with the next message besides comments. */
export function replyLines(model: MapModel, { label, approvedIds }: Designs, { answers = {}, picks = {}, drafts = {} }: ReplyParts): ReplyLine[] {
  const answerLines = Object.entries(answers).flatMap(([question, answer]): ReplyLine[] => (answer ? [{ key: `answer ${question}`, screenId: answer.screenId, label: `${answer.screen}: ${answer.option}`, text: `${answer.screen}: “${question}” ${answer.option}` }] : []));
  const pickLines = Object.entries(picks).flatMap(([screenId, pick]): ReplyLine[] => {
    const screen = model.find(screenId);
    const chosen = pick && screen && versionsOf(screen).find(({ id }) => id === pick.revisionId);
    if (!chosen) return [];
    const others = leftOut(screen, pick, approvedIds).map(label);
    return [{ key: `pick ${screenId}`, screenId, label: `${screen.name}: go on with ${label(chosen)}`, text: `${screen.name}: go on with ${label(chosen)}.${others.length > 0 ? ` ${others.join(" and ")} ${others.length === 1 ? "is" : "are"} set aside.` : ""} This approves nothing yet.` }];
  });
  const draftLines = Object.entries(drafts).flatMap(([screenId, name]): ReplyLine[] => {
    const planned = model.find(screenId)?.planned;
    return name && planned ? [{ key: `draft ${screenId}`, screenId, ...draftWords(name, planned) }] : [];
  });
  return [...answerLines, ...pickLines, ...draftLines];
}

export const replyText = (lines: readonly ReplyLine[]) => (lines.length === 0 ? "" : `From the review in the Studio:\n${lines.map(({ text }) => `- ${text}`).join("\n")}`);
