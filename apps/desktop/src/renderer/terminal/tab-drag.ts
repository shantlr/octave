export interface TabBox {
  left: number;
  width: number;
}

/** Between two tabs, as in the styles. */
export const tabGap = 3;

/** Where tabs of these widths come to rest, also while some of them still move. */
export function restingBoxes(widths: readonly number[]): TabBox[] {
  let left = 0;
  return widths.map((width) => {
    const box = { left, width };
    left += width + tabGap;
    return box;
  });
}

/** Where a held tab is after the pointer has moved this far, and which place that gives it. A neighbor gives way once the tab covers half of it. */
export function dragTab(boxes: readonly TabBox[], from: number, by: number): { moved: number; to: number } {
  const own = boxes[from]!;
  const last = boxes.at(-1)!;
  const moved = Math.max(boxes[0]!.left - own.left, Math.min(last.left + last.width - own.left - own.width, by));
  const left = own.left + moved;
  const right = left + own.width;
  const after = boxes.filter((box, index) => index > from && right > box.left + box.width / 2).length;
  const before = boxes.filter((box, index) => index < from && left < box.left + box.width / 2).length;
  return { moved, to: from + after - before };
}

/** How far a tab that is not held gives way. */
export function giveWay(boxes: readonly TabBox[], from: number, to: number, index: number) {
  const room = boxes[from]!.width + tabGap;
  if (index > from && index <= to) return -room;
  return index < from && index >= to ? room : 0;
}

export function moveId(ids: readonly string[], from: number, to: number) {
  const others = ids.toSpliced(from, 1);
  return others.toSpliced(to, 0, ids[from]!);
}
