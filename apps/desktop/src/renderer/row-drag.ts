export interface RowDrag {
  /** Every row in its order before the drag, to notice when the list changes underneath. */
  ids: string[];
  /** The rows in hand, in their order. */
  held: string[];
  others: string[];
  /** The top of each row before the drag. */
  tops: ReadonlyMap<string, number>;
  /** How far each held row moves to join the grabbed one. */
  gather: ReadonlyMap<string, number>;
  /** slots[k] is the top of the held block when k other rows stand above it. */
  slots: number[];
  size: number;
  /** The top of the gathered block while the grabbed row is still in its place. */
  home: number;
  top: number;
  to: number;
}

export function startDrag(ids: string[], heights: number[], grabbed: string, isHeld: (id: string) => boolean): RowDrag {
  const tops = new Map<string, number>();
  const within = new Map<string, number>();
  const others: string[] = [];
  const slots = [0];
  let size = 0;
  let home = 0;
  ids.forEach((id, index) => {
    const height = heights[index]!;
    tops.set(id, size + slots.at(-1)!);
    if (id === grabbed) home = slots.at(-1)!;
    if (isHeld(id)) {
      within.set(id, size);
      size += height;
    } else {
      others.push(id);
      slots.push(slots.at(-1)! + height);
    }
  });
  const gather = new Map(Array.from(within, ([id, offset]) => [id, home + offset - tops.get(id)!]));
  return { ids, held: [...within.keys()], others, tops, gather, slots, size, home, top: home, to: slots.indexOf(home) };
}

export function dragBy(drag: RowDrag, dy: number): RowDrag {
  const top = Math.max(0, Math.min(drag.home + dy, drag.slots.at(-1)!));
  // Measure against the original slots, never an animated neighbor.
  let to = 0;
  drag.slots.forEach((slot, index) => {
    if (Math.abs(slot - top) < Math.abs(drag.slots[to]! - top)) to = index;
  });
  return { ...drag, top, to };
}

/** How far a row that is not in hand makes way. */
export function shiftOf(drag: RowDrag, id: string) {
  const index = drag.others.indexOf(id);
  return drag.slots[index]! + (index >= drag.to ? drag.size : 0) - drag.tops.get(id)!;
}

export function insertRows(others: string[], held: string[], to: number) {
  return others.toSpliced(to, 0, ...held);
}

/** One place up or down from the grabbed row. Rows that were apart gather there. */
export function stepRows(ids: string[], grabbed: string, isHeld: (id: string) => boolean, step: 1 | -1) {
  const others = ids.filter(id => !isHeld(id));
  const above = ids.slice(0, ids.indexOf(grabbed)).filter(id => !isHeld(id)).length;
  return insertRows(others, ids.filter(isHeld), Math.max(0, Math.min(above + step, others.length)));
}
