import type { Discussion } from "@octave/contracts";
import type { BriefProgress } from "./progress.ts";

interface Row {
  session: Discussion | undefined;
  brief: BriefProgress | undefined;
  level: number;
  depth: number;
  straight: boolean;
  rails: number[];
  children: boolean;
  detached: boolean;
  last: boolean;
  description: string | undefined;
}

/** The plan already has pane order. Replace a draft in place with its open session. */
export function sidebarTree(sessions: Discussion[], plan: BriefProgress[], drafts: BriefProgress[]) {
  const remaining = new Map(sessions.map(session => [session.id, session]));
  const rows: Row[] = [];
  const visible = new Map<string, Row>();
  const parents = new Map<Row, Row>();
  const forks = new Set<Row>();
  const path: Row[] = [];
  let lastRoot: Row | undefined;
  const titles = new Map(plan.map(item => [item.id, item.title]));
  function append(session?: Discussion, brief?: BriefProgress) {
    // Requires can be listed in any order. Never substitute a sibling for a hidden parent.
    const requires = brief?.requires ?? [];
    const parent = requires.length ? plan.findLast(item => item.id && requires.includes(item.id)) : undefined;
    const owner = parent?.id ? visible.get(parent.id) : undefined;
    // Pane order may return to a branch after another root or sibling.
    // Break the line there instead of connecting to an unrelated row.
    const detached = !!owner && path[owner.level] !== owner;
    const level = owner ? owner.level + 1 : 0;
    const sibling = owner ? path[level] : lastRoot;
    if (!detached && sibling) sibling.last = false;
    const row: Row = {
      session, brief, level, depth: 0, straight: false, detached, rails: [], children: false, last: true,
      description: requires.length ? "Requires " + requires.map(id => titles.get(id) ?? id).join(" and ") : undefined,
    };
    if (!owner) lastRoot = row;
    else {
      parents.set(row, owner);
      if (owner.children) forks.add(owner);
      if (!detached) owner.children = true;
    }
    path.length = detached ? 0 : level;
    path[level] = row;
    if (brief?.id) visible.set(brief.id, row);
    rows.push(row);
  }
  for (const brief of plan) {
    if (brief.state === "Draft") append(undefined, brief);
    else if (brief.sessionId && remaining.has(brief.sessionId)) {
      append(remaining.get(brief.sessionId), brief);
      remaining.delete(brief.sessionId);
    }
  }
  for (const session of remaining.values()) append(session);
  if (!plan.length) for (const draft of drafts) append(undefined, draft);

  // Track sibling rails by ancestry, even when several levels share one icon column.
  const continuing = new Map<number, number>();
  for (const row of rows) {
    const parent = parents.get(row);
    if (parent) {
      row.straight = !row.detached && !forks.has(parent);
      row.depth = parent.depth + (row.straight ? 0 : 1);
    }
    for (const level of continuing.keys()) {
      if (level >= row.level || (row.detached && level > 0)) continuing.delete(level);
    }
    row.rails = [...continuing.values()];
    if (!row.last) continuing.set(row.level, row.depth);
  }
  return rows;
}
