import type { TweakCommit } from "./design-tweaks.ts";
import { renderDesignComment, type DesignComment } from "./design-comments.ts";
import { renderCodeComment, type CodeComment } from "./review.ts";

/** A part of a reply or of the brief as it is shown. It refers to the rendered text, not to the Markdown behind it. */
export interface Passage {
  /** Offsets in the rendered text of the whole reply or brief. */
  start: number;
  end: number;
  /** The rendered text between them. */
  quote: string;
  /** The same text can be in a reply more than once. This is the place of this one, from 1, and how many there are. */
  place: number;
  places: number;
}

/** A note on a passage. It waits next to the draft of its discussion and becomes part of the next message. */
export interface PassageComment extends Passage {
  id: string;
  discussionId: string;
  /** The agent reply may still grow. `null` for the brief of the discussion, which can change. The quote records what was visible at selection time. */
  entryId: string | null;
  /** The quote is a whole open question of the brief, and the text answers it. Such a comment waits in the thread of its question, or else in Main. */
  isQuestion?: true;
  text: string;
}

/** What a message was made of, so exactly that leaves the draft when the message is accepted. */
export interface SubmittedDraft {
  text: string;
  /** What goes back into the draft when no agent read the message, if that is more than `text`. Selected quick replies are part of it. */
  returned?: string;
  /** Of comments on replies, on mockups and on code. */
  commentIds: string[];
  /** The part of a mockup that this message settles. */
  commit?: TweakCommit;
}

export function describePlace({ text, quote, start }: { text: string; quote: string; start: number }) {
  let place = 0;
  let places = 0;
  for (let at = text.indexOf(quote); quote !== "" && at !== -1; at = text.indexOf(quote, at + 1)) {
    places += 1;
    if (at === start) place = places;
  }
  return { place, places };
}

/**
 * Whether the passage is still exactly where it was. A comment never moves to a place that only looks similar.
 * A growing reply can repeat the words further down, so there may be more places than before.
 */
export function isInPlace(text: string, { start, end, quote, place, places }: Passage) {
  if (text.slice(start, end) !== quote) return false;
  const now = describePlace({ text, quote, start });
  return now.place === place && now.places >= places;
}

/** The message as the agent gets it and as the discussion keeps it. Without comments, it is the text as it was typed. */
export function renderMessage(text: string, comments: readonly PassageComment[], codeComments: readonly CodeComment[] = [], designComments: readonly DesignComment[] = []) {
  if (comments.length + codeComments.length + designComments.length === 0) return text;
  const notes = comments.map(({ entryId, isQuestion, quote, place, places, text: note }) => {
    if (isQuestion) return `Question: ${quote}\n\n${note}`;
    const passage = `> ${quote.replaceAll("\n", "\n> ")}`;
    // Only the place tells two passages with the same words apart.
    const where = entryId === null ? "brief" : "reply";
    const which = places > 1 ? `\n\n(Place ${place} of ${places} with these words in the ${where})` : entryId === null ? "\n\n(From the brief)" : "";
    return `${passage}${which}\n\n${note}`;
  });
  return [...notes, ...designComments.map(renderDesignComment), ...codeComments.map(renderCodeComment), ...(text.trim() === "" ? [] : [`---\n\n${text}`])].join("\n\n");
}
