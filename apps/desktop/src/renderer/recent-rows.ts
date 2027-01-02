import type { Discussion } from "@octave/contracts";

export const needsYou = (status: string | undefined) => status === "Question" || status === "New" || status === "Failed";

/**
 * The recent sessions in the rows that the core gave them, and all others with one of the `alerts`.
 * One that starts to wait goes below those that `waited` already, so that none of them moves.
 */
export function recentRows(open: readonly Discussion[], recentIds: readonly string[], alerts: readonly string[], waited: readonly string[]) {
  const sessions = new Map(open.map((session) => [session.id, session]));
  const recent = recentIds.flatMap((id) => sessions.get(id) ?? []);
  const waiting = open.filter(({ id }) => alerts.includes(id) && !recentIds.includes(id));
  const place = ({ id }: Discussion) => (waited.includes(id) ? waited.indexOf(id) : waited.length);
  return { recent, waiting: waiting.toSorted((a, b) => place(a) - place(b)) };
}
