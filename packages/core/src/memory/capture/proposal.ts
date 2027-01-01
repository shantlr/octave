import { decisionLimits } from "../../decision-evidence.ts";
import type { MemoryItem } from "../contract.ts";
import type { Delivery } from "./ledger.ts";

/** One claim of an agent about something the person wrote. Nothing in it is trusted, and it cannot name a project ID. */
export interface Proposal {
  /** The reference of a message, or of one remark in it. */
  message: string;
  quote: string;
  kind: MemoryItem["kind"];
  status: "settled" | "tentative" | "deferred" | "dropped" | "solved";
  topic: string;
  statement: string;
  /** The ID or the exact words of what it takes the place of. */
  corrects: string | null;
  reach: "discussion" | "project" | "personal";
  /** It would still hold for a feature that does not exist yet. */
  lasting: boolean;
  sharedWith: string[];
}

export const toolName = "report_knowledge";
export const proposalLimits = { items: 20, topic: 60, quote: 2000, names: 5, characters: 40_000 } as const;

const kinds = ["decision", "preference", "problem", "proposal", "observation"] as const;
const statuses = ["settled", "tentative", "deferred", "dropped", "solved"] as const;
const reaches = ["discussion", "project", "personal"] as const;

export const inputSchema = {
  type: "object",
  additionalProperties: false,
  required: ["items"],
  properties: {
    items: {
      type: "array",
      minItems: 1,
      maxItems: proposalLimits.items,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["message", "quote", "kind", "status", "topic", "statement", "lasting"],
        properties: {
          message: { type: "string", description: "The reference that Octave gave to the user's message, or to the one remark in it that you quote." },
          quote: { type: "string", maxLength: proposalLimits.quote, description: "The user's own words, copied exactly from that message. Never your words, and never a passage that the user quoted." },
          kind: { type: "string", enum: kinds, description: "preference: how the user likes things in general, beyond one feature. decision: what one feature does or how it is built. problem: something that is still unsolved, also when a solution is decided and not built yet. proposal: a solution under discussion. observation: a lasting fact. Report a need and a dropped solution as two items." },
          status: { type: "string", enum: statuses, description: "settled only if the user committed to it. A doubt, a question or an idea is tentative. deferred: a choice for later. A problem that still happens is settled, also while nobody works on it. dropped: the user gave it up. solved: only for a problem, once the user says that it no longer happens. Name the problem in corrects. An approved plan solves nothing yet." },
          topic: { type: "string", maxLength: proposalLimits.topic, description: "One to three words, the same ones as before for the same subject." },
          statement: { type: "string", maxLength: decisionLimits.text, description: "One sentence that a new colleague understands without this discussion. Say what was chosen, by its behavior or its exact words, and never only point at it, as in 'the first mockup', 'option B' or the name of a suggestion. If the conversation does not show what it was, the status is tentative. Keep the user's limits and doubts." },
          corrects: { type: ["string", "null"], description: "Only if this takes the place of an earlier statement: that statement, or its ref. Several can be known, so repeat what tells it apart. If this says a lasting rule from the project knowledge again or changes one, always name its ref." },
          reach: { type: "string", enum: reaches, description: "discussion: only for the work at hand. project: the default. personal: how the user likes to work everywhere." },
          lasting: { type: "boolean", description: "Would this still hold for a feature that does not exist yet? true only for a settled rule about how all work is done, built, tested or handed over. false for how one feature behaves or looks, and for a wish about the feature under discussion, also when the user says always, never or as possible. In doubt false. A changed rule stays true." },
          sharedWith: { type: "array", maxItems: proposalLimits.names, items: { type: "string" }, description: "Other projects by name, only if the user said in the quote that it holds for them too." },
        },
      },
    },
  },
} as const;

export const guidance = `Report what the user decided, prefers, wants solved or gave up, if it will still matter in later discussions.
Leave out what only matters for the current step, what can be read in the code, and what you or a tool suggested. "Go", "yes" or a mockup that the user asked for approves nothing beyond the step at hand. Also leave out that a brief was approved, or that work was started, built or merged, because Octave records that itself.
Report a correction as well, and say what it corrects. Each point is an item of its own: a message with a firm choice and a doubt gives two, and the doubt never hides the choice. A problem that the user calls solved is a point as well. If nothing qualifies, report nothing.`;

export const toolDescription = `${guidance}
Call it at most once in a turn, with all items together, right after you understood the message. Octave checks each item against the user's words and decides who can see it. Do not mention the report or the references in your answer.`;

const shorten = (text: string) => {
  const line = text.replace(/\s+/g, " ").trim();
  return JSON.stringify(line.length > 50 ? `${line.slice(0, 50).trimEnd()}…` : line);
};

export const remarkRefs = ({ ref, comments }: Pick<Delivery, "ref" | "comments">) => comments.map(({ id, text }, index) => ({ ref: `${ref}.${index + 1}`, id, text }));

/** Goes below the message on its way to the agent. The discussion keeps the message without it. */
export function renderReferences(delivery: Pick<Delivery, "ref" | "comments">) {
  const remarks = remarkRefs(delivery).map(({ ref, text }) => `\n- ${ref}: ${shorten(text)}`);
  const what = remarks.length === 0 ? `The message above has the reference ${delivery.ref}.` : `The remarks in the message above have these references:${remarks.join("")}`;
  return `\n\n<octave-reference>\n${what}${remarks.length === 0 ? "" : "\n"} First check it: does the user state a rule, a choice, a preference, a correction or a dropped idea that still holds in later discussions? If so, call the tool ${toolName} before you answer, also when a short answer is wanted. If not, ignore this. Never mention it.\n</octave-reference>`;
}

const fields = ["message", "quote", "kind", "status", "topic", "statement", "corrects", "reach", "lasting", "sharedWith"];
const isOneOf = <Value extends string>(values: readonly Value[], value: unknown): value is Value => values.some((other) => other === value);
/** Stored text has no NUL character. */
const isText = (value: unknown, limit: number): value is string => typeof value === "string" && value.trim() !== "" && value.length <= limit && !value.includes("\0");

export function readItems(input: unknown): unknown[] | undefined {
  if (typeof input !== "object" || input === null || Array.isArray(input) || Object.keys(input).some((key) => key !== "items")) return undefined;
  const { items } = input as { items?: unknown };
  return Array.isArray(items) && items.length <= proposalLimits.items && JSON.stringify(items).length <= proposalLimits.characters ? items : undefined;
}

export function parseProposal(value: unknown): Proposal | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  // An extra field, such as a project ID, would be a claim that nobody checked.
  if (Object.keys(value).some((key) => !fields.includes(key))) return undefined;
  const { message, quote, kind, status, topic, statement, corrects = null, reach = "project", lasting = false, sharedWith = [] } = value as Record<string, unknown>;
  if (!isText(message, 100) || !isText(quote, proposalLimits.quote) || !isText(topic, proposalLimits.topic) || !isText(statement, decisionLimits.text)) return undefined;
  if (!isOneOf(kinds, kind) || !isOneOf(statuses, status) || !isOneOf(reaches, reach)) return undefined;
  if (typeof lasting !== "boolean") return undefined;
  if (status === "solved" && kind !== "problem") return undefined;
  if (corrects !== null && corrects !== "" && !isText(corrects, decisionLimits.text)) return undefined;
  if (!Array.isArray(sharedWith) || sharedWith.length > proposalLimits.names || !sharedWith.every((name) => isText(name, 200))) return undefined;
  const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
  return { message: message.trim(), quote: quote.trim(), kind, status, topic: oneLine(topic), statement: oneLine(statement), corrects: corrects === "" ? null : (corrects as string | null), reach, lasting, sharedWith: sharedWith as string[] };
}
