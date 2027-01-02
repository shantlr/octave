import { documentText, emptyBrief, newOutcomeId, readDocument, type Brief, type BriefRevision, type BriefType, type Outcome, type Plan } from "@octave/contracts";

export type SavedDocument =
  | { status: "saved"; document: string }
  /** Somebody else wrote meanwhile. The event with their text follows. */
  | { status: "conflict" }
  | { status: "failed"; problem: string };

export const conflictText = "The agent updated the brief while you were editing. Save again to use your text instead, or cancel to see the update.";

const explain = (result: { status: string; reason?: string } | undefined, document: string): SavedDocument =>
  result?.status === "accepted" ? { status: "saved", document }
  : result?.reason === "out-of-date" ? { status: "conflict" }
  : { status: "failed", problem: "Your changes were not saved. Try again." };

function read(text: string): Brief | { status: "failed"; problem: string } {
  const brief = readDocument(emptyBrief, text);
  if (!brief) return { status: "failed", problem: "A section is too long. Shorten it before saving." };
  return brief.goal ? brief : { status: "failed", problem: "Enter the goal before the first heading." };
}

/** One brief of a discussion. It keeps its ID, and every other brief stays as it is. */
export async function saveDocument(discussionId: string, saved: Brief & { plan: Plan }, outcome: Outcome, document: string): Promise<SavedDocument> {
  const brief = read(document);
  if ("status" in brief) return brief;
  const outcomes = saved.plan.outcomes.map((item) => (item.id === outcome.id ? { ...item, document } : item));
  return explain(await window.octave.saveBrief(discussionId, { ...saved, plan: { ...saved.plan, outcomes } }).catch(() => undefined), document);
}

interface FirstBrief {
  discussionId: string;
  saved: Brief | undefined;
  revisions: readonly BriefRevision[];
  title: string;
  type: BriefType;
  text: string;
  /** The directions of the designs that are approved already. */
  mockups: string[];
}

/** The first brief of a discussion. It is part of a plan from the beginning, like every later one. */
export async function saveFirstBrief({ discussionId, saved = emptyBrief, revisions, title, type, text, mockups }: FirstBrief): Promise<SavedDocument> {
  const brief = read(text);
  if ("status" in brief) return brief;
  const id = type === "experiment" ? "experiment" : newOutcomeId(undefined, revisions);
  // An experiment has sections of its own, so its text stays as it was written.
  const document = type === "experiment" ? text : documentText(brief);
  const outcome = { id, ...(type === "experiment" && { type }), title, document, requires: [], mockups };
  return explain(await window.octave.saveBrief(discussionId, { ...saved, plan: { branch: "main", outcomes: [outcome] } }).catch(() => undefined), document);
}
