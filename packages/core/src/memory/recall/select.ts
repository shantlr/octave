import type { DecisionRecord, KnowledgePart, KnowledgeUse } from "@octave/contracts";
import type { MemoryItem } from "../contract.ts";
import { groupOf, isGuidance, isNeverBuilt, type StateOf } from "../groups.ts";
import { renderKnowledge, type TitleList } from "./render.ts";
import { rankMatches, recordTermsOf, type NamedTopic, type Subject } from "./terms.ts";

/**
 * UTF-16 units of everything that is added for knowledge. Rules and what was said here always go along, so this only stops
 * something that has gone wrong. It is apart from the limit of a handoff, and so knowledge pushes no message out of that.
 */
export const knowledgeLimit = 40_000;
/** Of one topic, in full. From a bigger one, only the best matches. */
export const maxOfTopic = 6;
/** A long message can name many topics. What comes after these is only listed. */
const maxTopics = 4;
/** Outcomes grow in number with every piece of work. A question about earlier work gets more. */
const maxEvidence = { none: 2, topic: 6, work: 6 } as const;
/** A long message shares some word with almost everything, so then one in the text of a record proves nothing. */
const manyTerms = 20;

export interface SelectionSource {
  candidates: readonly MemoryItem[];
  excludedIds: ReadonlySet<string>;
  /** What this session is known to have, by ID. Empty for a new one. */
  sent: ReadonlyMap<string, number>;
  /** Of this discussion, for a new session. */
  decisions: readonly DecisionRecord[];
  /** The decisions that go out with the same message. None in a session that continues. */
  handedOver: readonly DecisionRecord[];
  /** The topics that the message names, and its words. */
  topics: readonly NamedTopic[];
  words: ReadonlyMap<string, string>;
  /** Only for outcomes of earlier work. */
  subject: Subject;
  /** Discussions whose records always go along. */
  family: ReadonlySet<string>;
  stateOf: StateOf;
  /** Where the work of a discussion was planned. Missing for one of another project, which must not be named. */
  rootOf: (discussionId: string) => { id: string; title: string } | undefined;
  /** Topics whose titles this session has. */
  listed?: ReadonlySet<string>;
  /** What the person wants in full. */
  requested?: ReadonlySet<string>;
  /** The discussion was told an older version, which its old messages can repeat. These go first. */
  corrected?: ReadonlySet<string>;
  /** This session was started without these, and the person let them in again. */
  returned?: ReadonlySet<string>;
  homeProjectId: string;
  limit: number;
}

export interface Selected {
  item: MemoryItem;
  use: KnowledgeUse;
  part: KnowledgePart;
  /** The named topic that brought it. */
  topic?: string;
  /** The words of the message that it matches. Missing where the whole topic goes along. */
  matches?: string[];
}

export interface TopicSelection {
  name: string;
  /** Everything about it that could go along. */
  total: number;
  /** What only goes along as a title, by the discussion that it comes from. That can be nowhere that may be named. */
  more: { id: string | null; title: string | null; items: MemoryItem[] }[];
  /** Whether these titles go along now, or the session has them already. */
  titles: "new" | "known" | "none";
}

export interface Selection {
  used: Selected[];
  topics: TopicSelection[];
  related: { item: MemoryItem; reason: "state" | "no-room" }[];
  /** At most `limit` long. */
  text: string;
  /** An older version of these was told, and the news about them does not fit. Nothing with the old version may stand then. */
  untold: MemoryItem[];
}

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

/** How much an outcome has to do with a question about earlier work. Its sentences are always the same, so only its topic counts. */
function relevanceOf(item: MemoryItem, { own, names, weak }: Subject) {
  const topic = recordTermsOf(item.topic);
  const count = (wanted: ReadonlySet<string>) => [...topic].filter((term) => wanted.has(term)).length;
  const inTopic = count(own);
  const named = names.filter((name) => name.every((word) => topic.has(word))).length;
  if (inTopic + named === 0 || (named === 0 && own.size > manyTerms && inTopic < 2)) return 0;
  return 3 * inTopic + 2 * named + 0.5 * count(weak);
}

/** What took the place of these, also in several steps. */
function successorsOf(items: readonly MemoryItem[], ids: ReadonlySet<string>) {
  const byId = new Map(items.map((item) => [item.id, item]));
  const found = new Set<string>();
  for (const id of ids) {
    let next = byId.get(id)?.replacedBy;
    while (next !== undefined && !found.has(next)) {
      found.add(next);
      next = byId.get(next)?.replacedBy;
    }
  }
  return found;
}

const newestFirst = (one: MemoryItem, other: MemoryItem) => (other.position ?? 0) - (one.position ?? 0);

/** The same source always gives the same result, whatever the order of the candidates. Asks no model. */
export function selectKnowledge(source: SelectionSource): Selection {
  const { candidates, excludedIds, sent, decisions, handedOver, topics, words, subject, family, stateOf, rootOf, listed = new Set(), requested = new Set(), corrected = new Set(), returned = new Set(), homeProjectId, limit } = source;
  const withdrawnDecisions = new Set(decisions.filter(({ status }) => status === "withdrawn").map(({ id }) => id));
  const isOwn = ({ scope, origin, place }: MemoryItem) => (origin !== undefined && family.has(origin)) || (scope.kind === "discussion" && place !== "rule");
  const topicOf = (item: MemoryItem) => topics.find(({ spellings }) => spellings.includes(item.topic));
  const partOf = (item: MemoryItem): Pick<Selected, "part" | "topic"> => {
    if (groupOf(item, stateOf) === "rule") return { part: "rule" };
    if (isOwn(item)) return { part: "discussion" };
    const topic = item.isEvidence ? undefined : topicOf(item)?.name;
    return topic === undefined ? { part: "other" } : { part: "topic", topic };
  };

  const used: Selected[] = [];
  const related: Selection["related"] = [];
  const news = { changed: [] as MemoryItem[], ended: [] as MemoryItem[] };
  const pool: MemoryItem[] = [];
  const visible = [...new Map(candidates.map((item) => [item.id, item])).values()].filter(({ id, state }) => !excludedIds.has(id) && state !== "withdrawn").sort((one, other) => newestFirst(one, other) || (one.id < other.id ? -1 : 1));
  for (const item of visible) {
    const known = sent.get(item.id);
    // A proposal is something to talk about, also while nobody has dropped it.
    const holds = item.state === "active" && item.kind !== "proposal";
    if (!holds) {
      if (known !== undefined && known !== item.revision) news.ended.push(item);
      related.push({ item, reason: "state" });
    } else if (known === item.revision) used.push({ item, use: "known", ...partOf(item) });
    else if (known !== undefined) news.changed.push(item);
    else if (item.decisionId !== undefined && withdrawnDecisions.has(item.decisionId)) related.push({ item, reason: "state" });
    else if (decisionOf(item, handedOver)) used.push({ item, use: "handoff", ...partOf(item) });
    else pool.push(item);
  }
  // A dropped implementation holds no longer, and still is the answer to what became of it.
  if (subject.history !== "none") {
    for (const entry of related.filter(({ item }) => item.isEvidence && item.state === "abandoned" && !sent.has(item.id))) {
      related.splice(related.indexOf(entry), 1);
      pool.push(entry.item);
    }
  }

  const taken = { fresh: [] as MemoryItem[], rules: [] as MemoryItem[], changed: [] as MemoryItem[], ended: [] as MemoryItem[], lists: [] as TitleList[] };
  const untold: MemoryItem[] = [];
  let length = 0;
  const fits = <List extends keyof typeof taken>(list: List, item: (typeof taken)[List][number]) => {
    const next = { ...taken, [list]: [...taken[list], item] };
    const after = renderKnowledge(next, homeProjectId).length;
    if (after > limit) return false;
    (taken[list] as unknown[]).push(item);
    length = after;
    return true;
  };
  // Before anything new, because the agent would otherwise go on with something wrong.
  for (const item of news.ended) if (!fits("ended", item)) untold.push(item);
  for (const item of news.changed) if (!fits("changed", item)) untold.push(item);

  const decided = new Set<MemoryItem>();
  const take = (item: MemoryItem, how: Omit<Selected, "item" | "use"> = partOf(item)) => {
    if (decided.has(item)) return;
    decided.add(item);
    if (fits(how.part === "rule" ? "rules" : "fresh", item)) used.push({ item, use: "new", ...how });
    else {
      related.push({ item, reason: "no-room" });
      if (corrected.has(item.id)) untold.push(item);
    }
  };

  // The agent hears that these end, or can read their old words, so it also has to hear what holds instead.
  const successors = successorsOf(visible, new Set([...sent.keys(), ...corrected]));
  for (const item of pool) if (corrected.has(item.id) || successors.has(item.id) || returned.has(item.id)) take(item);
  for (const item of pool) if (!item.isEvidence && partOf(item).part === "rule") take(item);
  for (const item of pool) if (!item.isEvidence && partOf(item).part === "discussion") take(item);

  // Whatever the message names by now.
  for (const item of pool) if (requested.has(item.id)) take(item, isOwn(item) || item.isEvidence ? partOf(item) : { part: "topic", topic: topicOf(item)?.name ?? item.topic });

  const chosen: TopicSelection[] = [];
  const isElsewhere = (item: MemoryItem) => item.state === "active" && item.kind !== "proposal" && !item.isEvidence && !isOwn(item) && groupOf(item, stateOf) !== "rule" && !isNeverBuilt(item, stateOf);
  for (const [index, topic] of topics.entries()) {
    const all = visible.filter((item) => isElsewhere(item) && topicOf(item) === topic && !used.some((entry) => entry.item === item && entry.use === "handoff"));
    if (all.length === 0) continue;
    const isWhole = all.length <= maxOfTopic && index < maxTopics;
    const matches = isWhole ? all.map((item) => ({ item, words: undefined })) : index < maxTopics ? rankMatches(all, topic, words).slice(0, maxOfTopic) : [];
    const part = { part: "topic", topic: topic.name } as const;
    for (const { item, words: found } of matches) {
      const known = used.find((entry) => entry.item === item);
      if (known) Object.assign(known, part, found && { matches: found });
      else if (pool.includes(item)) take(item, { ...part, ...(found && { matches: found }) });
    }

    // A record that the session has, or that goes along in full, needs no title.
    const rest = all.filter((item) => !used.some((entry) => entry.item === item) && !taken.changed.includes(item));
    const placeOf = ({ origin }: MemoryItem) => (origin === undefined ? undefined : rootOf(origin));
    const more = [...Map.groupBy(rest, (item) => placeOf(item)?.id ?? null)].map(([id, items]) => ({ id, title: placeOf(items[0]!)?.title ?? null, items }));
    const isGoing = more.length > 0 && !listed.has(topic.name) && fits("lists", { topic: topic.name, sessions: more.map(({ id, title, items }) => ({ id, title, count: items.length })) });
    chosen.push({ name: topic.name, total: all.length, more, titles: isGoing ? "new" : listed.has(topic.name) ? "known" : "none" });
  }

  // Outcomes of earlier work: for a question about that, or when the message has the whole title.
  const outcomes = pool.filter((item) => item.isEvidence && !decided.has(item)).map((item) => ({ item, score: subject.history === "none" ? (topicOf(item) ? 1 : 0) : relevanceOf(item, subject) }));
  const wanted = outcomes.filter(({ score }) => score > 0 || subject.history === "work").toSorted((one, other) => other.score - one.score || newestFirst(one.item, other.item));
  for (const [index, { item }] of wanted.entries()) {
    if (index < maxEvidence[subject.history]) take(item);
    else related.push({ item, reason: "no-room" });
  }

  for (const item of taken.changed) used.push({ item, use: "changed", ...partOf(item) });
  for (const item of taken.ended) used.push({ item, use: "ended", ...partOf(item) });
  // The best match of a topic comes first, and otherwise what is new.
  const uses: KnowledgeUse[] = ["new", "changed", "ended", "handoff", "known"];
  used.sort((one, other) => uses.indexOf(one.use) - uses.indexOf(other.use));
  return {
    used,
    topics: chosen,
    related: related.filter(({ item }) => !taken.ended.includes(item)),
    text: length === 0 ? "" : renderKnowledge(taken, homeProjectId),
    untold,
  };
}
