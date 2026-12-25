import { briefLines, briefSections, storableText, type BriefProposal, type DraftInput, type ProposedItem } from "@octave/contracts";

/** Far above a useful brief. Anything longer is a mistake of the agent. */
export const maxReplyLength = 200_000;
const maxItems = 60;
const maxItemLength = 4000;

export type ReadProposal =
  | { status: "ready"; proposal: BriefProposal; droppedItems: number }
  /** `detail` is a fixed code for the diagnostics. It never quotes the reply. */
  | { status: "failed"; failure: "unreadable-reply" | "unsupported-claims"; detail: "no-json" | "wrong-shape" | "no-valid-source" };

class WrongShape extends Error {}

/**
 * Reads the reply of an agent. One wrong shape refuses all of it, because the rest could be cut or mixed up as well.
 * An item whose sources do not all exist is left out alone and counted.
 */
export function readProposal(reply: string, { sources }: DraftInput): ReadProposal {
  let value: unknown;
  try {
    // Some models put the object into a code block, whatever they are told.
    value = JSON.parse(/^```(?:json)?\s*\n([\s\S]*?)\n```$/.exec(reply.trim())?.[1] ?? reply);
  } catch {
    return { status: "failed", failure: "unreadable-reply", detail: "no-json" };
  }

  const byLabel = new Map(sources.map(({ label, kind, id }) => [label, { kind, id }]));
  let droppedItems = 0;
  const readItem = (item: unknown, isParagraph: boolean): ProposedItem[] => {
    if (typeof item !== "object" || item === null) throw new WrongShape();
    const { text, sources: labels } = item as Record<string, unknown>;
    if (typeof text !== "string" || text.length > maxItemLength || !Array.isArray(labels) || labels.length > sources.length + maxItems || !labels.every((label) => typeof label === "string")) throw new WrongShape();
    // A line of the brief is one item, so an item may not have several.
    const line = isParagraph ? storableText(text).trim() : (briefLines(storableText(text).replace(/\s+/g, " "))[0] ?? "");
    if (line === "") return [];
    const references = [...new Set(labels)].map((label) => byLabel.get(label));
    if (references.length === 0 || references.includes(undefined)) {
      droppedItems += 1;
      return [];
    }
    return [{ text: line, references: references as ProposedItem["references"] }];
  };

  try {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new WrongShape();
    const input = value as Record<string, unknown>;
    const proposal = Object.fromEntries(
      briefSections.map((section) => {
        const part = input[section];
        if (section === "goal") return [section, part === null ? [] : readItem(part, true)];
        if (!Array.isArray(part) || part.length > maxItems) throw new WrongShape();
        const items = part.flatMap((item) => readItem(item, false));
        return [section, items.filter(({ text }, index) => items.findIndex((other) => other.text === text) === index)];
      }),
    ) as BriefProposal;
    if (droppedItems > 0 && Object.values(proposal).every((items) => items.length === 0)) return { status: "failed", failure: "unsupported-claims", detail: "no-valid-source" };
    return { status: "ready", proposal, droppedItems };
  } catch (error) {
    if (error instanceof WrongShape) return { status: "failed", failure: "unreadable-reply", detail: "wrong-shape" };
    throw error;
  }
}
