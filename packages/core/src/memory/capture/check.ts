import type { Entry } from "@octave/contracts";
import { findEvidence, isSameText, overlaps, validateDecisionReport, type DecisionEvidence, type DecisionRejection, type KnownDecision, type UserMessageDelivery } from "../../decision-evidence.ts";
import type { Store } from "../../store.ts";
import type { MemoryScope } from "../contract.ts";
import { groupOf } from "../groups.ts";
import { refOf } from "../recall/render.ts";
import { withOwnWords, type Delivery, type Ledger } from "./ledger.ts";
import { parseProposal, remarkRefs, type Proposal } from "./proposal.ts";
import type { KnownItem, MemoryStore } from "./store.ts";
import { addsNothing, clearMatch, findPointer, holdsInGeneral, isBareChoice, isForProject, isPassing, labelsIn, mentions, namesPartOf, plain, restsOn, saysSolved, saysTheSame, sharesWords, wordsOf } from "./words.ts";

export type Outcome =
  | "saved"
  /** Saved, and it took the place of an older one. */
  | "replaced"
  /** Saved as not settled, because nobody could tell from it what was chosen. */
  | "unclear"
  /** The person said that a known problem is over. */
  | "solved"
  /** The person did not say that, or nobody knows of such a problem. */
  | "not-solved"
  | DecisionRejection
  /** A bare "yes" or "go", which says nothing without what it answers. */
  | "bare-assent"
  /** The person only repeated what an agent had written before. */
  | "agent-words"
  /** The person edited or took back something about it after this message. */
  | "before-edit"
  /** It is unclear what it corrects. */
  | "unknown-target";

export interface CheckedItem {
  outcome: Outcome;
  /** The message that it was about, if there is one. */
  submissionId: string | null;
}

export interface Report {
  discussionId: string;
  /** Of the run, or of the background request. */
  reporterId: string;
  readThrough: number;
  items: readonly unknown[];
}

/** Another look at the message can still find what these missed. */
export const isRecoverable = (outcome: Outcome) => outcome === "stale" || outcome === "malformed" || outcome === "excerpt-not-found" || outcome === "excerpt-ambiguous" || outcome === "unknown-source" || outcome === "unknown-target";

const stateOf = { settled: "active", tentative: "tentative", deferred: "deferred", dropped: "abandoned" } as const;
const maxTargets = 5;
/** What the agents of a discussion wrote. Splitting it into words is slow, so that happens at most once for each report. */
type Replies = { position: number; original: string; text: string; plain?: string }[];
/** The latest replies before a message. What a short answer is about stands in there. */
const answered = 5;
const width = { discussion: 0, project: 1, shared: 2, personal: 3 } as const;

/** The one way from the words of an agent into the memory. Belongs into the change that saves the result. */
export class Checker {
  readonly #store: Store;
  readonly #memory: MemoryStore;
  readonly #ledger: Ledger;

  constructor(store: Store, ledger: Ledger) {
    this.#store = store;
    this.#memory = store.memory;
    this.#ledger = ledger;
  }

  check(report: Report): CheckedItem[] {
    const own = new Set<string>();
    let loaded: Replies | undefined;
    const replies = () => (loaded ??= this.#repliesIn(report.discussionId));
    return report.items.map((value) => {
      const proposal = parseProposal(value);
      if (!proposal) return { outcome: "malformed", submissionId: null };
      const source = this.#locate(report.discussionId, proposal);
      if (!source) return { outcome: "unknown-source", submissionId: null };
      return { outcome: this.#checkItem(report, proposal, source, own, replies), submissionId: source.delivery.submissionId };
    });
  }

  /** What an agent can still correct by itself. Says nothing about whether the message was delivered. */
  preview(discussionId: string, value: unknown): { submissionId: string | null; problem: "malformed" | "unknown-source" | "excerpt-not-found" | "excerpt-ambiguous" | null } {
    const proposal = parseProposal(value);
    if (!proposal) return { submissionId: null, problem: "malformed" };
    const source = this.#locate(discussionId, proposal);
    if (!source) return { submissionId: null, problem: "unknown-source" };
    const { submissionId, entryId } = source.delivery;
    // A message on its way has no entry yet.
    if (entryId === null) return { submissionId, problem: null };
    const deliveries = this.#ledger.forChecks(discussionId).map((delivery) => ({ ...delivery, status: "read" as const }));
    const found = findEvidence({ messageId: entryId, commentId: source.commentId, excerpt: proposal.quote }, { discussionId, runId: "", ...this.#recordsFor(source.delivery, deliveries) });
    if (!("rejection" in found)) return { submissionId, problem: null };
    return { submissionId, problem: found.rejection === "excerpt-ambiguous" || found.rejection === "excerpt-not-found" ? found.rejection : "unknown-source" };
  }

  /** What a choice points at instead of saying it. An agent can still say it better. */
  pointerIn(discussionId: string, value: unknown) {
    const proposal = parseProposal(value);
    if (!proposal || !isChoice(proposal)) return undefined;
    return findPointer(proposal.statement, new Set(this.#repliesIn(discussionId).slice(-answered).flatMap(({ original }) => labelsIn(original))));
  }

  /** What an item could mean that names no clear target. Nothing that is left out of this discussion, because an agent reads it. */
  possibleTargets(discussionId: string, value: unknown): KnownItem[] {
    const proposal = parseProposal(value);
    if (!proposal || proposal.corrects === null) return [];
    const excluded = new Set(this.#memory.read(discussionId, null).excludedIds);
    const current = this.#memory.known(discussionId).filter((item) => !hasEnded(item) && (proposal.status !== "solved" || item.kind === "problem"));
    if (findTarget(proposal, current)) return [];
    return current.filter((item) => !excluded.has(item.id) && sharesWords(`${item.topic} ${item.text}`, `${proposal.topic} ${proposal.statement}`)).slice(-maxTargets);
  }

  #locate(discussionId: string, { message, quote }: Pick<Proposal, "message" | "quote">): { delivery: Delivery; commentId: string | null } | undefined {
    const deliveries = this.#ledger.ofDiscussion(discussionId).filter(({ isGenerated, wasOff }) => isGenerated === 0 && wasOff === 0);
    for (const delivery of deliveries) {
      if (delivery.ref === message) {
        if (delivery.comments.length === 0) return { delivery, commentId: null };
        // The whole message was named. One remark with these words is as clear as its own reference.
        const having = delivery.comments.filter(({ text }) => ` ${plain(text)} `.includes(` ${plain(quote)} `));
        return having.length === 1 ? { delivery, commentId: having[0]!.id } : undefined;
      }
      const remark = remarkRefs(delivery).find(({ ref }) => ref === message);
      if (remark) return { delivery, commentId: remark.id };
    }
    return undefined;
  }

  #recordsFor({ entryId, comments }: Delivery, deliveries: readonly UserMessageDelivery[]) {
    const ids = new Set([entryId, ...comments.map(({ quote }) => quote?.entryId ?? null)].filter((id) => id !== null));
    const entries = [...ids].flatMap((id) => this.#store.findEntry(id) ?? []).map(withOwnWords);
    return { entries, entryById: new Map(entries.map((entry): [string, Entry] => [entry.id, entry])), deliveryById: new Map(deliveries.map((delivery) => [delivery.entryId, delivery])) };
  }

  #checkItem({ discussionId, reporterId, readThrough }: Report, proposal: Proposal, { delivery, commentId }: { delivery: Delivery; commentId: string | null }, own: Set<string>, replies: () => Replies): Outcome {
    const { kind, statement, quote: excerpt } = proposal;
    const deliveries = this.#ledger.forChecks(discussionId);
    const { entries, entryById, deliveryById } = this.#recordsFor(delivery, deliveries);
    const messageId = delivery.entryId ?? delivery.submissionId;
    const located = findEvidence({ messageId, commentId, excerpt }, { discussionId, runId: reporterId, entryById, deliveryById });
    if ("rejection" in located) return located.rejection;
    const { evidence, position } = located;

    const words = wordsOf(evidence.excerpt);
    // Below a passage it is clear what "yes" is about. Anywhere else, only the agent says so.
    const before = this.#before(replies(), messageId);
    const labels = new Set(before.flatMap(({ original }) => labelsIn(original)));
    const message = delivery.comments.find(({ id }) => id === commentId)?.text ?? entryById.get(messageId)!.text;
    // “The first one” is a choice, and the replies before it say of what.
    const isPointing = isBareChoice(evidence.excerpt, labels) || findPointer(evidence.excerpt, labels) !== undefined;
    const isBacked = isPointing && restsOn(statement, [message, evidence.quote?.text ?? "", ...before.map(({ original }) => original)].join("\n"));
    if (words.length <= 3 && !evidence.quote && !isBacked && !namesPartOf(evidence.excerpt, statement)) return "bare-assent";
    if (proposal.status === "solved") return this.#solve(proposal, { discussionId, evidence, position, readThrough, deliveries, own });
    const isUnclear = isChoice(proposal) && (findPointer(statement, labels) !== undefined || (isPointing && !isBacked));
    if (words.length >= 5 && this.#wasSaidByAgent(replies(), messageId, words)) return "agent-words";

    const isLasting = proposal.lasting && isChoice(proposal) && !isUnclear && proposal.reach !== "discussion" && !isPassing(evidence.excerpt);
    const known = this.#memory.known(discussionId);
    const state = isUnclear ? "tentative" : stateOf[proposal.status];
    const isAbout = (item: KnownItem) => item.places.some((place) => overlaps(place, evidence)) || (item.decisionId !== undefined && item.sourceEntryId === messageId);
    const isRepeat = (item: KnownItem) => isAbout(item) || isSameText(item.text, statement);

    // Whatever the person took back stays so, until they say it again in a later message.
    if (known.some((item) => hasEnded(item) && isRepeat(item) && !own.has(item.id) && position <= (item.state === "superseded" ? (item.replacedAt ?? item.position) : item.state === "resolved" ? positionOf(item) : item.position))) return "withdrawn";
    const isTouched = (item: KnownItem) => item.touchedAt !== null && position <= item.touchedAt;
    const isRelated = (item: KnownItem) => plain(item.topic) === plain(proposal.topic) || item.places.some((place) => place.messageId === messageId && place.commentId === commentId);
    // One sentence can hold two points, and the agent reports each. Only the same statement again is a repeat then.
    const isOtherPoint = (item: KnownItem) => own.has(item.id) && (item.kind !== kind || !isSameText(item.text, statement));
    const repeated = known.filter((item) => !hasEnded(item) && isRepeat(item) && !isOtherPoint(item));
    // The agent said it again, and now it can be understood.
    const vague = isUnclear || repeated.some((item) => isSameText(item.text, statement)) ? undefined : repeated.find((item) => item.state === "tentative" && item.kind === kind && item.touchedAt === null && findPointer(item.text, labels) !== undefined);
    const same = vague ?? repeated[0];
    // The same words later, and now they are settled, or are not any more.
    const isNewRule = same !== undefined && isLasting && same.state === state && same.place === undefined && same.decisionId === undefined && !isRule(same) && positionOf(same) < position && !isAbout(same);
    const isNewState = isNewRule || vague !== undefined || (same !== undefined && same.state !== state && same.kind === kind && positionOf(same) < position && !isAbout(same));
    if (same && !isNewState) return "duplicate";
    if (known.some((item) => isTouched(item) && isRelated(item))) return "before-edit";

    // The agent cannot weigh a correction that it has not read.
    if (isBehindOf(deliveries, position, readThrough)) return "stale";

    if (kind === "decision" && state === "active") {
      const report = { discussionId, runId: reporterId, readThrough, proposals: [{ text: statement, rationale: "", messageId, commentId, excerpt, commitment: "explicit", replacesDecisionId: null }] };
      const others = known.filter((item) => item.id !== same?.id && !own.has(item.id) && item.kind === "decision" && item.origin === discussionId);
      const [verdict] = validateDecisionReport({ report, entries, deliveries, decisions: others.map((item) => toKnownDecision(item, discussionId)) });
      if (verdict!.status === "rejected") return verdict!.reason;
    }

    const placed = this.#place(discussionId, proposal, evidence, message, isLasting);
    const current = known.filter((item) => !hasEnded(item));
    // A rule that is said again in other words is still one rule, also when the agent does not notice.
    const restated = isLasting ? current.findLast((item) => isRule(item) && item.state === "active" && saysTheSame(item.text, statement)) : undefined;
    const target = (proposal.corrects === null ? (isNewState ? same : undefined) : (findTarget(proposal, current.filter((item) => item !== vague)) ?? vague)) ?? restated;
    if (!target && proposal.corrects !== null && current.some((item) => sharesWords(`${item.topic} ${item.text}`, `${proposal.topic} ${statement}`))) return "unknown-target";
    // It goes on for everyone who has it, unless the person speaks of this project.
    const isWider = target !== undefined && isLasting && isRule(target) && width[placed.scope.kind] < width[target.scope.kind] && !isForProject(evidence.excerpt) && !this.#memory.namesWork(statement, target.scope.kind === "shared" ? target.scope.projectIds : []);
    const { scope, topic } = isWider ? target : placed;
    let isReplacing = false;
    if (target) {
      if (target.decisionId !== undefined || isTouched(target)) return "manual-decision";
      if (target !== vague && positionOf(target) >= position) return "invalid-replacement";
      // An exception for this discussion leaves the rule as it is, and so does a doubt about something that is settled.
      const isException = width[scope.kind] < width[target.scope.kind];
      // A problem stays open while its solution is only decided.
      const isPlan = target.kind === "problem" && kind !== "problem";
      // What one feature does ends no rule for all of them. Only giving the rule up does, or another rule.
      const isOneCase = isRule(target) && state === "active" && !isLasting && scope.kind !== "personal";
      isReplacing = !isException && !isPlan && !isOneCase && !this.#isNeededElsewhere(discussionId, target, scope) && !(target.state === "active" && (state === "tentative" || state === "deferred"));
    }
    // Reported late. The newer one was said with this one in mind, so this can only wait beside it.
    const isOvertaken = state === "active" && current.some((item) => item.id !== target?.id && item.state === "active" && item.kind === kind && plain(item.topic) === plain(topic) && positionOf(item) > position);
    const { id } = this.#memory.add({ scope, topic, kind, state: isOvertaken ? "tentative" : state, text: statement, isLasting, evidence, position, replaces: current.filter((item) => item === vague || (isReplacing && item === target)) });
    own.add(id);
    return isUnclear ? "unclear" : isReplacing ? "replaced" : "saved";
  }

  /** Only the person can say that a problem is over. An approval, a merge or an agent cannot. */
  #solve(proposal: Proposal, { discussionId, evidence, position, readThrough, deliveries, own }: { discussionId: string; evidence: DecisionEvidence; position: number; readThrough: number; deliveries: readonly UserMessageDelivery[]; own: Set<string> }): Outcome {
    if (!saysSolved(evidence.excerpt)) return "not-solved";
    if (isBehindOf(deliveries, position, readThrough)) return "stale";
    const problems = this.#memory.known(discussionId).filter(({ kind }) => kind === "problem");
    const wanted = { ...proposal, corrects: proposal.corrects ?? proposal.statement };
    const target = findTarget(wanted, problems.filter((item) => !hasEnded(item)));
    if (!target) {
      if (problems.some((item) => item.places.some((place) => overlaps(place, evidence)) || (hasEnded(item) && findTarget(wanted, [item])))) return "duplicate";
      return this.possibleTargets(discussionId, { ...wanted, message: proposal.message }).length > 0 ? "unknown-target" : "not-solved";
    }
    if (target.touchedAt !== null && position <= target.touchedAt) return "before-edit";
    if (positionOf(target) >= position || this.#isNeededElsewhere(discussionId, target, { kind: "discussion", discussionId })) return "invalid-replacement";
    this.#memory.resolve(target, evidence, position);
    own.add(target.id);
    return "solved";
  }

  #before(replies: Replies, messageId: string) {
    const { position } = this.#memory.sql.get<{ position: number }>(`SELECT position FROM entries WHERE id = ?`, messageId)!;
    return replies.filter((reply) => reply.position < position).slice(-answered);
  }

  /**
   * Who may see it. An agent only suggests how far it reaches, and whatever is in doubt stays in the project. Where an agent
   * implements something, a message is mostly about that change, so there it stays in the discussion.
   */
  #place(discussionId: string, { reach, kind, status, topic, statement, sharedWith }: Proposal, { excerpt, start, end }: DecisionEvidence, words: string, isLasting: boolean): { scope: MemoryScope; topic: string } {
    const home = this.#store.findDiscussion(discussionId)!.homeProjectId;
    if (reach === "discussion") return { scope: { kind: "discussion", discussionId }, topic };
    const isLocal = this.#store.implementations.findByDiscussion(discussionId) !== undefined && !holdsInGeneral(words, { start, end }, reach === "personal");
    // Outside of the project, a topic could tell what else was going on here.
    const safeTopic = addsNothing(topic, statement) && !this.#memory.namesWork(topic) ? topic : "General";
    if (!isLocal && reach === "personal" && kind === "preference" && status === "settled" && !this.#memory.namesWork(statement)) return { scope: { kind: "personal" }, topic: safeTopic };
    if (reach === "project" && sharedWith.length > 0) {
      const projects = this.#store.projects();
      const named = sharedWith.map((name) => projects.filter((project) => plain(project.name) === plain(name)));
      const isClear = named.every((found) => found.length === 1 && mentions(excerpt, found[0]!.name));
      const projectIds = [...new Set([home, ...named.flat().map(({ id }) => id)])];
      if (isClear && projectIds.length > 1 && addsNothing(statement, excerpt) && !this.#memory.namesWork(statement, projectIds)) return { scope: { kind: "shared", projectIds }, topic: safeTopic };
    }
    return { scope: isLocal && !isLasting ? { kind: "discussion", discussionId } : { kind: "project", projectId: home }, topic };
  }

  /** A shared statement also holds for others. Only its own project can end it, and only with something that reaches all of them. */
  #isNeededElsewhere(discussionId: string, { id, scope }: KnownItem, next: MemoryScope) {
    if (scope.kind !== "shared") return false;
    return !this.#memory.isFromProjectOf(discussionId, id) || (next.kind === "shared" && scope.projectIds.some((projectId) => !next.projectIds.includes(projectId)));
  }

  #repliesIn(discussionId: string): Replies {
    return this.#memory.sql.all<{ position: number; text: string }>(`SELECT position, text FROM entries WHERE discussion_id = ? AND role = 'agent' ORDER BY position`, discussionId).map(({ position, text }) => ({ position, original: text, text: text.normalize("NFKC").toLowerCase() }));
  }

  #wasSaidByAgent(replies: Replies, messageId: string, words: readonly string[]) {
    const { position } = this.#memory.sql.get<{ position: number }>(`SELECT position FROM entries WHERE id = ?`, messageId)!;
    const quote = ` ${words.join(" ")} `;
    // Most replies lack one of the words, and then nobody has to split them.
    return replies.some((reply) => reply.position < position && words.every((word) => reply.text.includes(word)) && ` ${(reply.plain ??= plain(reply.text))} `.includes(quote));
  }
}

/** An agent knows an item by the ref that came with its message, or by the ID that a request for gaps has. Other words count only for the same subject. A doubt about tags can mention the archive, and a correction of the archive leaves it alone. */
const findTarget = ({ corrects, topic }: Proposal, items: readonly KnownItem[]) =>
  corrects === null ? undefined : (items.find(({ id, text }) => id === corrects || refOf({ id }) === corrects || isSameText(text, corrects)) ?? clearMatch(corrects, items.filter((item) => plain(item.topic) === plain(topic) || sharesWords(item.topic, topic))));

/** Whether it says what holds from now on. */
const isChoice = ({ kind, status }: Proposal) => status === "settled" && (kind === "decision" || kind === "preference");

/** Whether it holds for all work, wherever that stands. */
const isRule = (item: KnownItem) => groupOf(item, () => undefined) === "rule";

const hasEnded = ({ state }: KnownItem) => state === "withdrawn" || state === "superseded" || state === "resolved";

/** Whether the agent had not read everything that came after the message. */
const isBehindOf = (deliveries: readonly UserMessageDelivery[], position: number, readThrough: number) => position > readThrough || deliveries.some((other) => other.position > position && other.status !== "returned" && (other.status !== "read" || other.position > readThrough));

/** Of the latest message or edit that it comes from. */
const positionOf = ({ places, touchedAt }: KnownItem) => Math.max(touchedAt ?? 0, ...places.map(({ position }) => position));

function toKnownDecision(item: KnownItem, discussionId: string): KnownDecision {
  const place = item.places.at(-1);
  const isOver = item.state === "withdrawn";
  return {
    record: { id: item.id, discussionId, sourceEntryId: item.sourceEntryId, text: item.text, rationale: "", status: item.state === "active" ? "active" : "withdrawn" },
    evidence: place ? { discussionId, messageId: place.messageId, commentId: place.commentId, start: place.start, end: place.end, messageRunId: "", reportedByRunId: "", quote: null, excerpt: "" } : null,
    undoneAt: isOver ? item.position : null,
    replacedAt: isOver || item.state === "active" ? null : (item.replacedAt ?? positionOf(item)),
    editedAt: item.state === "active" ? item.touchedAt : null,
  };
}
