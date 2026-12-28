import type { Discussion } from "@octave/contracts";
import { brainstormOf, isSelected, type Parents } from "./session-families.ts";

export interface Family {
  session: Discussion;
  /** Open implementation sessions, which the person can still leave out. */
  children: Discussion[];
}

interface Status {
  workspace: { discussions: Discussion[] } | undefined;
  parents: Parents;
  busy: ReadonlySet<string>;
}

/** What a bulk close would do now. The dialog shows it and the close follows it, so both always agree. */
export function planBulkClose({ workspace, parents, busy }: Status, selected: ReadonlySet<string>, checked: ReadonlySet<string>) {
  const open = workspace?.discussions.filter(({ closedAt }) => closedAt === null) ?? [];
  const byParent = Map.groupBy(open, ({ id }) => parents.get(id));
  const highlighted = open.filter(({ id }) => isSelected(id, selected, parents));
  // A child of a selected brainstorm belongs to that family, also when it was picked first.
  const sessions = highlighted.filter(({ id }) => !selected.has(brainstormOf(id, parents) ?? ""));
  const standalone = new Set(sessions.map(({ id }) => id));
  const families = sessions.map((session): Family => ({ session, children: byParent.get(session.id)?.filter(({ id }) => !standalone.has(id)) ?? [] }));
  // A running session keeps its whole family open, as closing it alone would.
  const closing = families.filter(({ session }) => !busy.has(session.id));
  const children = closing.flatMap(family => family.children);
  const idle = children.filter(({ id }) => !busy.has(id));
  const included = new Set(idle.filter(({ id }) => checked.has(id)).map(({ id }) => id));
  return {
    selectedCount: highlighted.length,
    families: closing,
    idle,
    included,
    total: closing.length + included.size,
    runningSessions: sessions.filter(({ id }) => busy.has(id)),
    runningChildren: children.filter(({ id }) => busy.has(id)),
    keepsFamilies: families.some(({ session, children }) => busy.has(session.id) && children.length > 0),
  };
}

export type BulkClosePlan = ReturnType<typeof planBulkClose>;
