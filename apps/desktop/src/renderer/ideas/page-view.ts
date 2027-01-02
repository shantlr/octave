import type { Idea } from "@octave/contracts";
import { notesOf, type IdeasPlace } from "./ideas-state.ts";
import type { WorkspaceData } from "../workspace-state.ts";
import { hasUnsavedWords, writtenNote } from "./written-notes.ts";

export type IdeasTab = "inbox" | "suggestions" | "explored";

/** How someone left the Ideas of one project. */
export interface PageView {
  /** The visit it belongs to, so a note that was asked for is opened once. */
  place: IdeasPlace;
  tab: IdeasTab;
  search: string;
  openId: string | undefined;
  draftId: string;
  position: Position;
}

/** The rows of a list from top to bottom, and where the first visible one was. */
export interface Position {
  scrollTop: number;
  rows: string[];
  /** Its index in the rows, or -1. */
  first: number;
  /** From the top of the visible part to the top of that row. Negative when it is cut off. */
  offset: number;
  /** The details that were open. Their height is part of the position. */
  unfolded: string[];
}

export const newId = () => `idea-${crypto.randomUUID()}`;

/** What the page shows first. Without a position it starts at the top. */
export function firstView(place: IdeasPlace, kept: PageView | undefined, ideas: WorkspaceData["ideas"]): Omit<PageView, "place" | "position"> & { position?: Position } {
  const notes = notesOf(ideas, place.projectId);
  const draftId = kept && isUnsavedDraft(kept.draftId, notes, ideas.notes) ? kept.draftId : newId();
  if (place.ideaId !== undefined && kept?.place !== place) return { tab: "inbox", search: "", openId: place.ideaId, draftId };
  const { tab, search, position } = kept ?? { tab: "inbox" as const, search: "" };
  const openId = notes.length === 0 && tab === "inbox" ? draftId : kept?.openId;
  const left = openId === undefined ? undefined : writtenNote(openId);
  // Its discard can still be on the way.
  const isBlank = openId !== draftId && left?.isNew && left.text.trim() === "";
  return { tab, search, openId: isBlank ? undefined : openId, draftId, ...(position && { position }) };
}

/** Words of a new idea that the workspace does not have. A deleted idea has none, unless newer words are on their way. */
export function isUnsavedDraft(draftId: string, notes: Idea[], all: Idea[]) {
  if (!writtenNote(draftId)?.text.trim() || notes.some(({ id }) => id === draftId)) return false;
  return hasUnsavedWords(draftId) || !all.some(({ id }) => id === draftId);
}

/** The row to put at the top: the first visible one, or else the nearest that is left. The one below wins a tie. */
export function nearestRow({ rows, first }: Pick<Position, "rows" | "first">, present: ReadonlySet<string>) {
  if (first < 0) return undefined;
  for (let distance = 0; distance < rows.length; distance++) {
    const found = [rows[first + distance], rows[first - distance]].find((row) => row !== undefined && present.has(row));
    if (found !== undefined) return found;
  }
  return undefined;
}

const rowsIn = (body: HTMLElement) => [...body.querySelectorAll<HTMLElement>("[data-row]")].filter((row) => row.checkVisibility());

/** Inside of the list, which is positioned. Boxes on screen would be too small while the dialog around it grows or shrinks. */
const topOf = (row: HTMLElement, body: HTMLElement) => row.offsetTop - body.scrollTop;

export function readPosition(body: HTMLElement): Position {
  const rows = rowsIn(body);
  const first = rows.findIndex((row) => topOf(row, body) + row.offsetHeight > 0);
  return {
    scrollTop: body.scrollTop,
    rows: rows.map((row) => row.dataset["row"]!),
    first,
    offset: first < 0 ? 0 : topOf(rows[first]!, body),
    unfolded: [...body.querySelectorAll<HTMLElement>("details[data-fold][open]")].map((details) => details.dataset["fold"]!),
  };
}

/** Brings the same rows back into view. The browser stops at the end of a shorter list. */
export function restorePosition(body: HTMLElement, position: Position) {
  for (const details of body.querySelectorAll<HTMLDetailsElement>("details[data-fold]")) {
    if (position.unfolded.includes(details.dataset["fold"]!)) details.open = true;
  }
  // Someone at the very top sees what is new there.
  if (position.scrollTop <= 0) return void (body.scrollTop = 0);
  const rows = new Map(rowsIn(body).map((row) => [row.dataset["row"]!, row]));
  const id = nearestRow(position, new Set(rows.keys()));
  if (id === undefined) return void (body.scrollTop = position.scrollTop);
  const row = rows.get(id)!;
  // Another row, or one that is shorter now, must not end up above the visible part.
  const isSame = id === position.rows[position.first] && position.offset + row.offsetHeight > 0;
  const offset = isSame ? position.offset : Math.max(0, position.offset);
  body.scrollTop = row.offsetTop - offset;
}
