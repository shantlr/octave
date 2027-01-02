import { documentText, readDocument, type Brief } from "@octave/contracts";

export type SavedDocument =
  | { status: "saved"; brief: Brief }
  /** `agentVersion` is what the text would replace when the person saves again. */
  | { status: "conflict"; agentVersion: number }
  | { status: "failed"; problem: string };

export const conflictText = "The agent updated the brief while you were editing. Save again to use your text instead, or cancel to see the update.";

/** `agentVersion` is that of the brief which the person started from. Without a success, the text has to stay on screen. */
export async function saveDocument(discussionId: string, brief: Brief, text: string, agentVersion: number, experimentTitle?: string): Promise<SavedDocument> {
  if (brief.agentVersion !== agentVersion) return { status: "conflict", agentVersion: brief.agentVersion };
  const next = readDocument(brief, text);
  if (!next) return { status: "failed", problem: "A section is too long. Shorten it before saving." };
  if (!next.goal) return { status: "failed", problem: "Enter the goal before the first heading." };
  if (experimentTitle) {
    next.plan = { branch: "main", outcomes: [{ id: "experiment", type: "experiment", title: experimentTitle, document: text, requires: [], mockups: brief.artifacts.filter(ref => ref.kind === "design").map(ref => ref.id) }] };
  } else if (documentText(next) === documentText(brief)) return { status: "saved", brief };
  const result = await window.octave.saveBrief(discussionId, next).catch(() => undefined);
  if (result?.status === "accepted") return { status: "saved", brief: next };
  // The event with the new version follows this answer.
  if (result?.reason === "out-of-date") return { status: "conflict", agentVersion: agentVersion + 1 };
  return { status: "failed", problem: "Your changes were not saved. Try again." };
}
