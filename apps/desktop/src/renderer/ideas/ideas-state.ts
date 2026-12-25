import type { Discussion, Idea, IdeasChange, IdeasSnapshot, IdeaSuggestion } from "@octave/contracts";
import { upsert } from "../workspace-state.ts";

/** Which notes are on screen, and which one is open. */
export interface IdeasPlace {
  projectId: string;
  /** An unknown one is a new note, which is saved with its first words. Without it, the newest note opens. */
  ideaId?: string;
}

export function applyIdeasChange(ideas: IdeasSnapshot, change: IdeasChange): IdeasSnapshot {
  switch (change.type) {
    case "idea.changed":
      return { ...ideas, notes: upsert(ideas.notes, change.idea) };
    case "ideas.linked":
      return { ...ideas, links: [...ideas.links, ...change.links] };
    case "suggestion.changed":
      return { ...ideas, suggestions: upsert(ideas.suggestions, change.suggestion) };
  }
}

/** The newest first. */
export const notesOf = ({ notes }: IdeasSnapshot, projectId: string) => notes.filter((note) => note.projectId === projectId && !note.isRemoved).toReversed();

export const pendingOf = ({ suggestions }: IdeasSnapshot, projectId: string): IdeaSuggestion[] => suggestions.filter((suggestion) => suggestion.projectId === projectId && suggestion.status === "pending");

/** The notes a discussion was started with, and those that were saved from it. */
export function notesAround({ notes, links }: IdeasSnapshot, { id }: Discussion) {
  const started = links.filter(({ discussionId }) => discussionId === id).map(({ ideaId }) => ideaId);
  const present = notes.filter(({ isRemoved }) => !isRemoved);
  const linked = started.flatMap((ideaId): Idea[] => present.filter((note) => note.id === ideaId));
  const saved = present.filter((note) => !started.includes(note.id) && note.sources.some(({ discussionId }) => discussionId === id));
  return { linked, saved };
}
