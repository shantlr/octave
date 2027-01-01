import type { Discussion, Idea, IdeaLink, IdeasChange, IdeasSnapshot, IdeaSuggestion, Implementation } from "@octave/contracts";
import { upsert } from "../upsert.ts";

/** Which notes are on screen, and which one is open. */
export interface IdeasPlace {
  projectId: string;
  /** Expand this note when arriving from a discussion. */
  ideaId?: string;
}

export function applyIdeasChange(ideas: IdeasSnapshot, change: IdeasChange): IdeasSnapshot {
  switch (change.type) {
    case "idea.changed":
      return { ...ideas, notes: upsert(ideas.notes, change.idea) };
    case "ideas.linked":
      return { ...ideas, links: addLinks(ideas.links, change.links) };
    case "suggestion.changed":
      return { ...ideas, suggestions: upsert(ideas.suggestions, change.suggestion) };
  }
}

/** A link can come with its discussion and again with its own event. */
export const addLinks = (links: IdeasSnapshot["links"], more: IdeasSnapshot["links"]) => [...links, ...more.filter((link) => !links.some(({ ideaId, discussionId }) => ideaId === link.ideaId && discussionId === link.discussionId))];

/** The newest first. */
export const notesOf = ({ notes }: IdeasSnapshot, projectId: string) => notes.filter((note) => note.projectId === projectId && !note.isRemoved).toReversed();

export const pendingOf = ({ suggestions }: IdeasSnapshot, projectId: string): IdeaSuggestion[] => suggestions.filter((suggestion) => suggestion.projectId === projectId && suggestion.status === "pending");

export interface RelatedWork {
  discussions: number;
  merged: number;
}

/** What came of each idea that started a discussion. An implementation counts for the discussion that it was planned in, and only once its merge is confirmed. */
export function relatedWork(links: readonly IdeaLink[], implementations: readonly Pick<Implementation, "planningDiscussionId" | "completion">[]): Map<string, RelatedWork> {
  const merged = Map.groupBy(implementations.filter(({ completion }) => completion?.status === "merged"), (work) => work.planningDiscussionId);
  const discussions = Map.groupBy(links, ({ ideaId }) => ideaId);
  return new Map([...discussions].map(([ideaId, own]) => {
    const ids = [...new Set(own.map(({ discussionId }) => discussionId))];
    return [ideaId, { discussions: ids.length, merged: ids.reduce((sum, id) => sum + (merged.get(id)?.length ?? 0), 0) }];
  }));
}

/** The notes a discussion was started with, and those that were saved from it. */
export function notesAround({ notes, links }: IdeasSnapshot, { id }: Discussion) {
  const started = links.filter(({ discussionId }) => discussionId === id).map(({ ideaId }) => ideaId);
  const present = notes.filter(({ isRemoved }) => !isRemoved);
  const linked = started.flatMap((ideaId): Idea[] => present.filter((note) => note.id === ideaId));
  const saved = present.filter((note) => !started.includes(note.id) && note.sources.some(({ discussionId }) => discussionId === id));
  return { linked, saved };
}
