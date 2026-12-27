import { sectionNames } from "@octave/contracts";

/** The parts of a drawn Markdown tree that matter here. */
interface Node {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  position?: { start: { line: number }; end: { line: number } } | undefined;
  children?: Node[];
}

interface Part {
  heading: string;
  /** Without the empty ones. Line numbers count from 1. */
  lines: { text: string; at: number }[];
  /** Where the next part starts. */
  end: number;
}

function splitParts(text: string) {
  const all = text.split("\n");
  const parts: Part[] = [{ heading: "", lines: [], end: all.length + 1 }];
  all.forEach((line, index) => {
    const at = index + 1;
    if (line.startsWith("## ")) {
      parts.at(-1)!.end = at;
      parts.push({ heading: line.trim(), lines: [], end: all.length + 1 });
    }
    if (line.trim()) parts.at(-1)!.lines.push({ text: line, at });
  });
  return parts;
}

/** `removed` has what stood before a line of the new text, or at its end. Sections are compared one by one, so a line that is gone stays in its own. */
export function compareLines(before: string, text: string) {
  const added = new Set<number>();
  const removed = new Map<number, string[]>();
  const remove = (at: number, line: string) => removed.set(at, [...(removed.get(at) ?? []), line]);
  const now = splitParts(text);
  const open = new Set(now);
  let last = 1;
  for (const old of splitParts(before)) {
    const part = now.find((one) => open.has(one) && one.heading === old.heading);
    if (!part) {
      for (const line of old.lines) remove(last, line.text);
      continue;
    }
    open.delete(part);
    compareParts(old, part, added, remove);
    last = part.end;
  }
  for (const { lines } of open) for (const { at } of lines) added.add(at);
  return { added, removed: new Map([...removed].sort(([one], [other]) => one - other)) };
}

/** Keeps the longest run of lines that both have. */
function compareParts({ lines: old }: Part, { lines: now, end }: Part, added: Set<number>, remove: (at: number, line: string) => void) {
  const lengths = Array.from({ length: old.length + 1 }, () => new Uint32Array(now.length + 1));
  for (let i = old.length - 1; i >= 0; i -= 1) {
    for (let j = now.length - 1; j >= 0; j -= 1) lengths[i]![j] = old[i]!.text === now[j]!.text ? lengths[i + 1]![j + 1]! + 1 : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!);
  }
  let i = 0;
  let j = 0;
  while (i < old.length || j < now.length) {
    if (i < old.length && j < now.length && old[i]!.text === now[j]!.text) {
      i += 1;
      j += 1;
    } else if (i < old.length && (j === now.length || lengths[i + 1]![j]! >= lengths[i]![j + 1]!)) {
      remove(now[j]?.at ?? end, old[i]!.text);
      i += 1;
    } else {
      added.add(now[j]!.at);
      j += 1;
    }
  }
}

/** Beyond this, only the new text is shown. Comparing takes as long as both texts multiplied. */
const maxLines = 1500;
const wordsOf = (line: string) => line.trim().replace(/^(?:#+|[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "");
const add = (node: Node, name: string) => (node.properties = { ...node.properties, className: [...((node.properties?.["className"] as string[] | undefined) ?? []), name] });
const textOf = (node: Node): string => node.value ?? node.children?.map(textOf).join("") ?? "";

/**
 * Marks the acceptance checks and, with an earlier text, what changed. It adds nothing to the text itself: what was removed
 * stands in elements of their own that passages skip, so a comment has the same place with and without the marks.
 */
export function briefPlugin(text: string, before?: string) {
  const isShort = before !== undefined && [before, text].every((part) => part.split("\n").length <= maxLines);
  return () => (root: Node) => {
    const blocks = root.children ?? [];
    blocks.forEach((block, index) => {
      if (block.tagName !== "ul") return;
      const heading = blocks.slice(0, index).findLast(({ type }) => type === "element");
      if (heading?.tagName === "h2" && textOf(heading).trim().toLowerCase() === sectionNames.acceptanceChecks.toLowerCase()) add(block, "checks");
    });
    if (!isShort) return;
    const { added, removed } = compareLines(before, text);
    const waiting = [...removed];
    const takeUntil = (line: number, tagName: string): Node[] => {
      const count = waiting.findIndex(([at]) => at > line);
      return waiting.splice(0, count === -1 ? waiting.length : count).flatMap(([, lines]) => lines).map((value) => ({
        type: "element", tagName, properties: { dataRemoved: "" }, children: [{ type: "element", tagName: "del", properties: {}, children: [{ type: "text", value: wordsOf(value) }] }],
      }));
    };
    const mark = (parent: Node, tagName: string) => {
      parent.children = (parent.children ?? []).flatMap((node): Node[] => {
        if (node.type !== "element" || !node.position) return [node];
        const { start, end } = node.position;
        // A list only stands around its items. What was removed before it still belongs outside.
        const isList = parent === root && (node.tagName === "ul" || node.tagName === "ol");
        const gone = takeUntil(start.line, tagName);
        if (isList) mark(node, "li");
        else if (Array.from({ length: end.line - start.line + 1 }, (_, offset) => start.line + offset).some((line) => added.has(line))) add(node, "added");
        return [...gone, node];
      });
    };
    mark(root, "p");
    root.children!.push(...takeUntil(Infinity, "p"));
  };
}
