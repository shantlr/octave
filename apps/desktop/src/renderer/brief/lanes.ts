import type { Outcome } from "@octave/contracts";

/** Briefs that depend on each other first, and then the independent ones. */
export function inPaneOrder<Row extends { node: Pick<Outcome, "id" | "requires"> }>(rows: Row[]) {
  const required = new Set(rows.flatMap(({ node }) => node.requires));
  const isIndependent = ({ node }: Row) => !node.requires.length && !required.has(node.id);
  return rows.toSorted((a, b) => Number(isIndependent(a)) - Number(isIndependent(b)));
}

/** Reserve a column until the child row, so a line passing another node never implies an edge to it. */
export function lanes(nodes: Outcome[]) {
  const edges = nodes.flatMap(({ id }, start) => nodes.flatMap(({ requires }, end) => requires.includes(id) ? [{ start, end, column: 0 }] : []));
  const columns = nodes.map((_, index) => {
    const busy = new Set(edges.filter(edge => edge.start < index && edge.end > index).map(edge => edge.column));
    const free = () => {
      let lane = 0;
      while (busy.has(lane)) lane++;
      return lane;
    };
    const incoming = edges.filter(edge => edge.end === index);
    const column = incoming.length ? Math.min(...incoming.map(edge => edge.column)) : free();
    for (const edge of edges.filter(edge => edge.start === index)) {
      edge.column = busy.has(column) ? free() : column;
      busy.add(edge.column);
    }
    return column;
  });
  const gap = 22 / Math.max(1, ...edges.map(edge => edge.column), ...columns);
  return columns.map((col, index) => {
    const center = 9 + col * gap;
    const paths = edges.flatMap(({ start, end, column }) => {
      if (index < start || index > end) return [];
      const x = 9 + column * gap;
      if (index === start) return [`M${center} 34 C${center} 46 ${x} 40 ${x} 58 V68`];
      if (index === end) return [`M${x} 0 V10 C${x} 28 ${center} 22 ${center} 34`];
      return [`M${x} 0 V68`];
    });
    return { center, paths, independent: !edges.some(edge => edge.start === index || edge.end === index) };
  });
}
