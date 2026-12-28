import type { Discussion } from "@octave/contracts";

export interface ThreadChoice {
  id: string;
  /** As in its tab. */
  name: string;
}

export const openThreads = (discussions: Discussion[], mainId: string) => discussions.filter(({ focus, closedAt }) => focus?.mainId === mainId && !closedAt);

/** The discussion that a thread belongs to, or the discussion itself. */
export const mainOf = (discussions: Discussion[], id: string) => discussions.find((discussion) => discussion.id === id)?.focus?.mainId ?? id;

/** Everyone who can get a message about the shared Studio, with Main first. */
export function receiversOf(discussions: Discussion[], mainId: string): [ThreadChoice, ...ThreadChoice[]] {
  return [{ id: mainId, name: "Main" }, ...openThreads(discussions, mainId).map(({ id, title }) => ({ id, name: title }))];
}

/** Main takes the place of a thread that has finished. */
export const receiverOf = (receivers: [ThreadChoice, ...ThreadChoice[]], id: string) => receivers.find((receiver) => receiver.id === id) ?? receivers[0];
