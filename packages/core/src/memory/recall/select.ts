import type { DecisionRecord, KnowledgeUse } from "@octave/contracts";
import type { MemoryItem } from "../contract.ts";
import { renderKnowledge } from "./render.ts";
import { termsOf } from "./terms.ts";

/** UTF-16 units of everything that is added for knowledge, with its labels and quotes. */
export const knowledgeLimit = 2000;
/** More records than this are a dump and no selection. */
const maxItems = 12;
/** The outcomes of a project grow in number, and must not take the room of its rules. More of them only get what is left. */
const maxEvidenceFirst = 2;

export interface SelectionSource {
  candidates: readonly MemoryItem[];
  excludedIds: ReadonlySet<string>;
  /** What this session is known to have, by ID. Empty for a new one. */
  sent: ReadonlyMap<string, number>;
  /** Of this discussion, for a new session. */
  decisions: readonly DecisionRecord[];
  /** The decisions that go out with the same message. None in a session that continues. */
  handedOver: readonly DecisionRecord[];
  /** What the message is about, in full. */
  topic: string;
  /** The discussion was told an older version, which its old messages can repeat. These go first. */
  corrected?: ReadonlySet<string>;
  homeProjectId: string;
  limit: number;
}

export interface Selected {
  item: MemoryItem;
  use: KnowledgeUse;
}

export interface Selection {
  used: Selected[];
  related: { item: MemoryItem; reason: "state" | "unrelated" | "no-room" }[];
  /** At most `limit` long. */
  text: string;
  /** An older version of these was told, and the news about them does not fit. Nothing with the old version may stand then. */
  untold: MemoryItem[];
}

const isGuidance = ({ kind }: MemoryItem) => kind === "decision" || kind === "preference";
const subjectOf = ({ topic }: MemoryItem) => topic.trim().toLowerCase().replace(/\s+/g, " ");
const same = (one: string, other: string) => one.trim().replace(/\s+/g, " ").toLowerCase() === other.trim().replace(/\s+/g, " ").toLowerCase();

/** The higher number holds where two records disagree. */
function specificity({ scope }: MemoryItem, homeProjectId: string) {
  if (scope.kind === "discussion") return 4;
  if (scope.kind === "project" && scope.projectId === homeProjectId) return 3;
  return scope.kind === "personal" ? 1 : 2;
}

/** Whether something narrower about the same topic is in `items`, so this one gives way here. */
export function hasException(item: MemoryItem, items: readonly MemoryItem[], homeProjectId: string) {
  return isGuidance(item) && items.some((other) => isGuidance(other) && subjectOf(other) === subjectOf(item) && specificity(other, homeProjectId) > specificity(item, homeProjectId));
}

/** The decision that says what `item` says. */
export const decisionOf = (item: MemoryItem, decisions: readonly DecisionRecord[]) => decisions.find(({ id }) => id === item.decisionId) ?? decisions.find(({ text }) => same(text, item.text));

/** The same source always gives the same result, whatever the order of the candidates. Asks no model. */
export function selectKnowledge({ candidates, excludedIds, sent, decisions, handedOver, topic, corrected = new Set(), homeProjectId, limit }: SelectionSource): Selection {
  const wanted = termsOf(topic);
  const overlap = (text: string) => [...termsOf(text)].filter((term) => wanted.has(term)).length;
  // The sentences of evidence are always the same, so only its topic says what it is about.
  const relevance = (item: MemoryItem) => 3 * overlap(item.topic) + (item.isEvidence ? 0 : overlap(item.text));
  const withdrawnDecisions = new Set(decisions.filter(({ status }) => status === "withdrawn").map(({ id }) => id));

  const used: Selected[] = [];
  const related: Selection["related"] = [];
  const news = { changed: [] as MemoryItem[], ended: [] as MemoryItem[] };
  const pool: MemoryItem[] = [];
  const visible = [...new Map(candidates.map((item) => [item.id, item])).values()].filter(({ id, state }) => !excludedIds.has(id) && state !== "withdrawn").sort((one, other) => (one.id < other.id ? -1 : 1));
  for (const item of visible) {
    const known = sent.get(item.id);
    // A proposal is something to talk about, also while nobody has dropped it.
    const holds = item.state === "active" && item.kind !== "proposal";
    if (!holds) {
      if (known !== undefined && known !== item.revision) news.ended.push(item);
      related.push({ item, reason: "state" });
    } else if (known === item.revision) used.push({ item, use: "known" });
    else if (known !== undefined) news.changed.push(item);
    else if (item.decisionId !== undefined && withdrawnDecisions.has(item.decisionId)) related.push({ item, reason: "state" });
    else if (decisionOf(item, handedOver)) used.push({ item, use: "handoff" });
    else pool.push(item);
  }

  const taken = { fresh: [] as MemoryItem[], changed: [] as MemoryItem[], ended: [] as MemoryItem[] };
  const untold: MemoryItem[] = [];
  const fits = (list: keyof typeof taken, item: MemoryItem) => {
    const next = { ...taken, [list]: [...taken[list], item] };
    if (renderKnowledge(next, homeProjectId).length > limit) return false;
    taken[list].push(item);
    return true;
  };
  // Before anything new, because the agent would otherwise go on with something wrong.
  for (const item of news.ended) if (!fits("ended", item)) untold.push(item);
  for (const item of news.changed) if (!fits("changed", item)) untold.push(item);

  const score = new Map(pool.map((item) => [item, 2 * Math.min(relevance(item), 5) + specificity(item, homeProjectId) + (isGuidance(item) ? 1 : 0)]));
  pool.sort((one, other) => Number(corrected.has(other.id)) - Number(corrected.has(one.id)) || score.get(other)! - score.get(one)! || specificity(other, homeProjectId) - specificity(one, homeProjectId));
  const decided = new Map<MemoryItem, boolean>();
  const take = (item: MemoryItem): boolean => {
    const earlier = decided.get(item);
    if (earlier !== undefined) return earlier;
    // The general rule without its exception would be wrong here, so the exception goes first, and without it neither goes.
    const exceptions = pool.filter((other) => hasException(item, [other], homeProjectId));
    const isTaken = exceptions.map(take).every(Boolean) && taken.fresh.length < maxItems && fits("fresh", item);
    decided.set(item, isTaken);
    if (!isTaken) {
      related.push({ item, reason: "no-room" });
      if (corrected.has(item.id)) untold.push(item);
    }
    return isTaken;
  };
  const later = new Set(pool.filter(({ id, isEvidence }) => isEvidence && !corrected.has(id)).slice(maxEvidenceFirst));
  for (const item of [...pool.filter((item) => !later.has(item)), ...later]) {
    // Rules can matter without sharing a word with the message. A problem or a fact elsewhere in the project does not.
    if (corrected.has(item.id) || isGuidance(item) || item.scope.kind === "discussion" || relevance(item) > 0) take(item);
    else related.push({ item, reason: "unrelated" });
  }

  return {
    used: [...taken.fresh.map((item) => ({ item, use: "new" as const })), ...taken.changed.map((item) => ({ item, use: "changed" as const })), ...taken.ended.map((item) => ({ item, use: "ended" as const })), ...used],
    related: related.filter(({ item }) => !taken.ended.includes(item)),
    text: renderKnowledge(taken, homeProjectId),
    untold,
  };
}
