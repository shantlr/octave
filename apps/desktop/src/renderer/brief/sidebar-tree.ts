import type { Discussion } from "@octave/contracts";
import type { BriefProgress } from "./progress.ts";

interface Row {
  session: Discussion | undefined;
  brief: BriefProgress | undefined;
  depth: number;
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
    const detached = !!owner && path[owner.depth] !== owner;
    const depth = owner ? owner.depth + 1 : 0;
    const sibling = owner ? path[depth] : lastRoot;
    if (!detached && sibling) sibling.last = false;
    const row: Row = {
      session, brief, depth, detached, rails: [], children: false, last: true,
      description: requires.length ? "Requires " + requires.map(id => titles.get(id) ?? id).join(" and ") : undefined,
    };
    if (!owner) lastRoot = row;
    else if (!detached) owner.children = true;
    path.length = detached ? 0 : depth;
    path[depth] = row;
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

  // Continue an ancestor's rail past its descendants only if another sibling follows.
  const continuing = new Set<number>();
  for (const row of rows) {
    for (const depth of continuing) if (depth >= row.depth || (row.detached && depth > 0)) continuing.delete(depth);
    row.rails = [...continuing];
    if (!row.last) continuing.add(row.depth);
  }
  return rows;
}
