export type Parents = ReadonlyMap<string, string | null>;

/** The brainstorm that a session belongs to in the sidebar. Work that started from another implementation stands on its own. */
export function brainstormOf(id: string, parents: Parents) {
  const parent = parents.get(id);
  return parent && !parents.has(parent) ? parent : undefined;
}

/** A selected brainstorm brings its implementation sessions along, also those that start later. */
export function isSelected(id: string, selected: ReadonlySet<string>, parents: Parents) {
  return selected.has(id) || selected.has(brainstormOf(id, parents) ?? "");
}

/** Within a selected family, any of its sessions deselects all of them. */
export function toggleSelected(id: string, selected: ReadonlySet<string>, parents: Parents) {
  const parent = brainstormOf(id, parents);
  const family = parent && selected.has(parent) ? parent : id;
  if (!selected.has(family)) return new Set(selected).add(id);
  return new Set([...selected].filter(member => member !== family && brainstormOf(member, parents) !== family));
}
