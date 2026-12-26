import type { DecisionRecord, Entry } from "@octave/contracts";

/**
 * Checks decisions that an agent claims to have found in the user's messages, before anything is stored.
 *
 * This proves where a decision comes from, never that the user meant it. An agent that calls "Looks interesting" an explicit
 * decision passes, because only a reader can tell. That is why the good outcome is called "structurally-valid".
 */

/** What the user reacted to. It is context, and never counts as the user's own words. */
export interface QuotedPassage {
  /** The message it was taken from. `null` when it comes from outside the discussion, such as a pasted document. */
  entryId: string | null;
  text: string;
}

export interface ReviewComment {
  id: string;
  /** `null` for a general remark next to the comments. */
  quote: QuotedPassage | null;
  /** Only what the user wrote about the passage. */
  text: string;
}

/**
 * - `pending`: sent, and nobody knows yet whether the agent will read it
 * - `read`: part of the agent's conversation
 * - `returned`: certainly not read
 * - `uncertain`: lost on the way, so it may or may not have been read
 */
export type DeliveryStatus = "pending" | "read" | "returned" | "uncertain";

/** The current state of one user message. Messages on their way belong here too, even before they have an entry. */
export interface UserMessageDelivery {
  entryId: string;
  discussionId: string;
  /** When the user sent it. Messages and undos of a discussion share one ascending count of whole numbers. */
  position: number;
  status: DeliveryStatus;
  /** Empty for an ordinary message. Otherwise every remark is one of these, and `Entry.text` is only how they are shown together. */
  comments: readonly ReviewComment[];
}

/** Where one decision was found. To be stored with it, because a `DecisionRecord` only knows the message. */
export interface DecisionEvidence {
  discussionId: string;
  messageId: string;
  /** The run that the message belongs to. Several messages can share one. */
  messageRunId: string;
  /** The run whose agent reported the decision. */
  reportedByRunId: string;
  commentId: string | null;
  quote: QuotedPassage | null;
  /** The user's words, exactly as they are in the message, whatever line breaks the agent gave. The range is in the comment, or in the message if there is none. */
  excerpt: string;
  start: number;
  end: number;
}

export interface KnownDecision {
  record: DecisionRecord;
  /** `null` when nobody stored it. The decision then covers its whole source message. */
  evidence: DecisionEvidence | null;
  // The times below use the same count as the messages, and are `null` if it never happened or is not known.
  /** When the user undid it. */
  undoneAt: number | null;
  /** Position of the message whose decision took its place. Its record is withdrawn as well, but the user did not take it back. */
  replacedAt: number | null;
  /** When the user last changed its text or rationale by hand. */
  editedAt: number | null;
}

/** Written by the agent, so nothing in it is trusted. It has no field for a discussion or a project, because it cannot choose one. */
export interface DecisionProposal {
  text: string;
  rationale: string;
  messageId: string;
  commentId: string | null;
  excerpt: string;
  /** The agent's own reading. Only `explicit` can become a decision. */
  commitment: "explicit" | "tentative";
  replacesDecisionId: string | null;
}

export interface DecisionReport {
  discussionId: string;
  runId: string;
  /** Position of the last user message that the agent had read when it reported. Set by Octave, never by the agent. */
  readThrough: number;
  proposals: readonly unknown[];
}

export interface DecisionValidationSource {
  report: DecisionReport;
  /** Messages of both roles, for sources and quotes. */
  entries: readonly Entry[];
  /** If an ID repeats, the last state counts. A user message that is missing here counts as older than all others. */
  deliveries: readonly UserMessageDelivery[];
  decisions: readonly KnownDecision[];
}

export type DecisionRejection =
  /** Not a proposal, or too long. */
  | "malformed"
  /** The agent itself says that the user did not settle it. */
  | "not-explicit"
  /** No such message or comment in this discussion. Does not say whether it exists elsewhere. */
  | "unknown-source"
  | "not-user-message"
  | "delivery-unconfirmed"
  /** The words are not the user's: missing, or only in a quoted passage. */
  | "excerpt-not-found"
  /** The words appear more than once, so it is open which place is meant. */
  | "excerpt-ambiguous"
  | "quote-out-of-scope"
  /** This very decision was undone or replaced, and the user has not come back to it since. */
  | "withdrawn"
  | "duplicate"
  /** Another decision was undone after this message. Different words could bring it back unnoticed. */
  | "before-undo"
  /** The user wrote something later that the agent had not taken in. */
  | "stale"
  /** The decision to replace is unknown here, no longer in force, or newer than this message. */
  | "invalid-replacement"
  /** The user wrote it down directly, or changed it by hand after this message. */
  | "manual-decision";

export type DecisionCheck =
  | {
      status: "structurally-valid";
      /** Has no ID yet. Whoever stores it gives it a new one, so it can never overwrite an existing record. */
      record: Omit<DecisionRecord, "id" | "sourceEntryId"> & { sourceEntryId: string };
      evidence: DecisionEvidence;
      replacesDecisionId: string | null;
    }
  | {
      /** Nothing to store again, but the record in force takes the place of an older one. An earlier report did not say so. */
      status: "already-recorded";
      decisionId: string;
      evidence: DecisionEvidence;
      replacesDecisionId: string;
    }
  | { status: "rejected"; reason: DecisionRejection; conflictingDecisionId: string | null };

/** Every active decision goes whole into each handoff, so one long record would take the place of the conversation. */
export const decisionLimits = { text: 500, rationale: 1000 } as const;

/** One result per proposal, in the same order. Changes nothing, and must run in the same transaction as storing the result. */
export function validateDecisionReport({ report, entries, deliveries, decisions }: DecisionValidationSource): DecisionCheck[] {
  const { discussionId, runId, readThrough } = report;
  // Everything of other discussions is dropped first, so the checks below cannot see it, not even under the same ID.
  const own = <Item extends { discussionId: string }>(items: readonly Item[]) => items.filter((item) => item.discussionId === discussionId);
  const entryById = new Map(own(entries).map((entry) => [entry.id, entry]));
  const deliveryById = new Map(own(deliveries).map((delivery) => [delivery.entryId, delivery]));
  const known = decisions.filter(({ record }) => record.discussionId === discussionId);
  checkPositions([...deliveryById.values()].map(({ position }) => position), [readThrough, ...known.flatMap(({ undoneAt, replacedAt, editedAt }) => [undoneAt, replacedAt, editedAt].filter((time) => time !== null))]);

  const active = known.filter(({ record }) => record.status === "active");
  const withdrawn = known.filter(({ record }) => record.status === "withdrawn");
  const acceptedHere: { evidence: DecisionEvidence; text: string }[] = [];
  const replacedHere = new Set<string>();

  const findReplacementProblem = (decisionId: string, position: number): DecisionRejection | undefined => {
    const replaced = active.find(({ record }) => record.id === decisionId);
    if (!replaced || replacedHere.has(decisionId)) return "invalid-replacement";
    const { record, editedAt } = replaced;
    if (record.sourceEntryId === null || (editedAt !== null && position <= editedAt)) return "manual-decision";
    // A message from before deliveries were tracked has only an entry.
    const replacedPosition = deliveryById.get(record.sourceEntryId)?.position ?? (entryById.has(record.sourceEntryId) ? -Infinity : Infinity);
    return replacedPosition < position ? undefined : "invalid-replacement";
  };

  const check = (value: unknown): DecisionCheck => {
    const proposal = parseProposal(value);
    if (!proposal) return rejected("malformed");
    if (proposal.commitment !== "explicit") return rejected("not-explicit");

    const { messageId, replacesDecisionId } = proposal;
    const located = findEvidence(proposal, { discussionId, runId, entryById, deliveryById });
    if ("rejection" in located) return rejected(located.rejection);
    const { evidence, position } = located;

    const isRepeatOf = (decision: KnownDecision) => hasSameSource(decision, evidence) || isSameText(decision.record.text, proposal.text);
    // Once a decision has ended, the user is free to make the same one again.
    const ended = withdrawn.find((decision) => position <= (decision.undoneAt ?? decision.replacedAt ?? Infinity) && isRepeatOf(decision));
    if (ended) return rejected("withdrawn", ended.record.id);

    const laterUndo = withdrawn.find(({ undoneAt }) => undoneAt !== null && position <= undoneAt);
    // The agent cannot weigh a correction that it has not read. A returned message never reached it and is still the user's to send.
    const isBehind = [...deliveryById.values()].some((other) => other.position > position && other.status !== "returned" && (other.status !== "read" || other.position > readThrough));
    const isStale = isBehind || position > readThrough;
    const replacementProblem = replacesDecisionId === null ? undefined : findReplacementProblem(replacesDecisionId, position);

    const existing = active.find(isRepeatOf);
    if (existing) {
      const isStillAsReported = existing.editedAt === null || position > existing.editedAt;
      const canReplace = !laterUndo && !isStale && !replacementProblem && isStillAsReported;
      if (replacesDecisionId === null || replacesDecisionId === existing.record.id || !canReplace) return rejected("duplicate", existing.record.id);
      replacedHere.add(replacesDecisionId);
      return { status: "already-recorded", decisionId: existing.record.id, evidence, replacesDecisionId };
    }
    if (acceptedHere.some((accepted) => overlaps(accepted.evidence, evidence) || isSameText(accepted.text, proposal.text))) return rejected("duplicate");
    if (laterUndo) return rejected("before-undo", laterUndo.record.id);
    if (isStale) return rejected("stale");
    if (replacementProblem) return rejected(replacementProblem, replacementProblem === "manual-decision" ? replacesDecisionId : null);

    if (replacesDecisionId !== null) replacedHere.add(replacesDecisionId);
    acceptedHere.push({ evidence, text: proposal.text });
    return {
      status: "structurally-valid",
      record: { discussionId, sourceEntryId: messageId, text: proposal.text, rationale: proposal.rationale, status: "active" },
      evidence,
      replacesDecisionId,
    };
  };
  return report.proposals.map(check);
}

export interface EvidenceSource {
  discussionId: string;
  /** The run whose agent reports. */
  runId: string;
  /** Only of this discussion. */
  entryById: ReadonlyMap<string, Entry>;
  deliveryById: ReadonlyMap<string, UserMessageDelivery>;
}

/** Where the user wrote these words. Holds for everything that an agent claims to have read, not only for decisions. */
export function findEvidence({ messageId, commentId, excerpt }: Pick<DecisionProposal, "messageId" | "commentId" | "excerpt">, { discussionId, runId, entryById, deliveryById }: EvidenceSource): { evidence: DecisionEvidence; position: number } | { rejection: DecisionRejection } {
  const delivery = deliveryById.get(messageId);
  const entry = entryById.get(messageId);
  if (entry && entry.role !== "user") return { rejection: "not-user-message" };
  // A message on its way may have no entry yet.
  if (delivery ? delivery.status !== "read" : entry) return { rejection: "delivery-unconfirmed" };
  if (!entry || !delivery) return { rejection: "unknown-source" };

  // The combined text of a review also contains the quoted passages, so a remark in it has to be named.
  const comment = delivery.comments.find(({ id }) => id === commentId);
  if (!comment && (commentId !== null || delivery.comments.length > 0)) return { rejection: "unknown-source" };
  const quote = comment?.quote ?? null;
  if (quote && quote.entryId !== null && !entryById.has(quote.entryId)) return { rejection: "quote-out-of-scope" };

  const [found, another] = findExcerpt(withoutQuotes(comment?.text ?? entry.text), excerpt);
  if (!found) return { rejection: "excerpt-not-found" };
  if (another) return { rejection: "excerpt-ambiguous" };
  return {
    evidence: { discussionId, messageId, messageRunId: entry.runId, reportedByRunId: runId, commentId, quote: quote && { entryId: quote.entryId, text: quote.text }, ...found },
    position: delivery.position,
  };
}

function rejected(reason: DecisionRejection, conflictingDecisionId: string | null = null): DecisionCheck {
  return { status: "rejected", reason, conflictingDecisionId };
}

/** Without a clear order no answer about "later" can be trusted, so a mistake of the caller must not pass quietly. */
function checkPositions(messages: number[], others: number[]) {
  if (![...messages, ...others].every(Number.isSafeInteger)) throw new RangeError("A position must be a whole number");
  if (new Set(messages).size !== messages.length) throw new RangeError("Two messages of a discussion cannot share a position");
}

const proposalFields = ["text", "rationale", "messageId", "commentId", "excerpt", "commitment", "replacesDecisionId"];

function parseProposal(value: unknown): DecisionProposal | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  // An extra field, such as a discussion, would be a claim that nobody checked.
  if (Object.keys(value).some((key) => !proposalFields.includes(key))) return undefined;
  const { text, rationale, messageId, commentId, excerpt, commitment, replacesDecisionId } = value as Record<string, unknown>;
  if (!isText(text) || !isText(rationale) || !isText(messageId) || !isText(excerpt)) return undefined;
  if ((commentId !== null && !isText(commentId)) || (replacesDecisionId !== null && !isText(replacesDecisionId))) return undefined;
  if (commitment !== "explicit" && commitment !== "tentative") return undefined;
  const proposal: DecisionProposal = { text: text.trim(), rationale: rationale.trim(), messageId, commentId, excerpt: excerpt.trim(), commitment, replacesDecisionId };
  if (proposal.text === "" || proposal.excerpt === "") return undefined;
  if (proposal.text.length > decisionLimits.text || proposal.rationale.length > decisionLimits.rationale) return undefined;
  return proposal;
}

/** Stored text has no NUL character. It also marks quoted lines below. */
const isText = (value: unknown): value is string => typeof value === "string" && !value.includes("\0");

/**
 * Blanks out Markdown quotes in the same length, so positions stay right and no excerpt can reach into or across one.
 * Markdown continues a quote on the next line even without a mark, so a quote ends only at an empty line, marked or not.
 */
function withoutQuotes(text: string) {
  let isQuoted = false;
  return text
    .split(/(\r\n|\r|\n)/)
    .map((part, index) => {
      if (index % 2 === 1) return part;
      const mark = /^\s*(?:(?:[-*+]|\d+[.)])\s+)*>/.exec(part)?.[0];
      const isBlanked = mark !== undefined || (isQuoted && part.trim() !== "");
      isQuoted = isBlanked && part.slice(mark?.length ?? 0).replace(/[\s>]/g, "") !== "";
      return isBlanked ? "\0".repeat(part.length) : part;
    })
    .join("");
}

const wordSegmenter = new Intl.Segmenter("en", { granularity: "word" });

/** The first two places with these whole words. Agents often change line breaks, so any white space matches any other. */
function findExcerpt(text: string, excerpt: string) {
  const pattern = new RegExp(excerpt.split(/\s+/).map((word) => word.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")).join("\\s+"), "g");
  const segments = wordSegmenter.segment(text);
  const isBoundary = (index: number) => index === text.length || segments.containing(index)?.index === index;
  const places: Pick<DecisionEvidence, "excerpt" | "start" | "end">[] = [];
  for (let match = pattern.exec(text); match && places.length < 2; match = pattern.exec(text)) {
    const start = match.index;
    const end = start + match[0].length;
    if (isBoundary(start) && isBoundary(end)) places.push({ excerpt: match[0], start, end });
    // Places can overlap, as "yes yes" does in "yes yes yes".
    pattern.lastIndex = start + 1;
  }
  return places;
}

function hasSameSource({ record, evidence: recorded }: KnownDecision, evidence: DecisionEvidence) {
  return recorded ? overlaps(recorded, evidence) : record.sourceEntryId === evidence.messageId;
}

type Place = Pick<DecisionEvidence, "messageId" | "commentId" | "start" | "end">;

export function overlaps(one: Place, other: Place) {
  return one.messageId === other.messageId && one.commentId === other.commentId && one.start < other.end && other.start < one.end;
}

/** Only for repeats. Different words for the same thing are not recognized here. */
export function isSameText(one: string, other: string) {
  const plain = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").replace(/[\s.!]+$/, "").trimStart();
  return plain(one) === plain(other);
}
