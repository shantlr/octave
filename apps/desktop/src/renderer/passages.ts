import { describePlace, isInPlace, type Passage } from "@octave/contracts";

/** The text of a reply as it is shown, and where each part of it is on the page. */
export interface RenderedText {
  text: string;
  nodes: { node: Text; start: number }[];
}

/** Offsets of passages count in this text, so a change here takes every saved comment out of its place. */
export function readText(reply: Element): RenderedText {
  const nodes: RenderedText["nodes"] = [];
  let text = "";
  let previous: Element | null = null;
  // What was removed from a brief is only shown beside its text, and is no part of it.
  const walker = document.createTreeWalker(reply, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) =>
    node instanceof Text ? NodeFilter.FILTER_ACCEPT : (node as Element).hasAttribute("data-removed") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    // Nothing stands between two cells, so their words would run together in a quote.
    const cell: Element | null = node.parentElement!.closest("th, td");
    if (cell && previous && cell !== previous) text += cell.parentElement === previous.parentElement ? "\t" : "\n";
    previous = cell;
    nodes.push({ node, start: text.length });
    text += node.data;
  }
  return { text, nodes };
}

export function rangeBetween({ nodes }: RenderedText, start: number, end: number) {
  const first = nodes.find((part) => start >= part.start && start < part.start + part.node.length);
  const last = nodes.find((part) => end > part.start && end <= part.start + part.node.length);
  if (!first || !last) return undefined;
  const range = document.createRange();
  range.setStart(first.node, start - first.start);
  range.setEnd(last.node, end - last.start);
  return range;
}

/** Undefined when the text is not exactly there any more. */
export const findPassage = (rendered: RenderedText, passage: Passage) => (isInPlace(rendered.text, passage) ? rangeBetween(rendered, passage.start, passage.end) : undefined);

const withoutSpace = (text: string) => text.replace(/\s/g, "");

/** What is selected, when all of it is in one agent reply or in the brief. */
export function selectedPassage(thread: Element): (Passage & { entryId: string | null }) | undefined {
  const selection = getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return undefined;
  const range = selection.getRangeAt(0);
  for (const reply of thread.querySelectorAll<HTMLElement>("[data-entry], [data-brief]")) {
    if (!range.intersectsNode(reply)) continue;
    const rendered = readText(reply);
    let start: number | undefined;
    let end = 0;
    for (const part of rendered.nodes) {
      if (!range.intersectsNode(part.node)) continue;
      const from = part.node === range.startContainer ? range.startOffset : 0;
      const to = part.node === range.endContainer ? range.endOffset : part.node.length;
      if (from >= to) continue;
      start ??= part.start + from;
      end = part.start + to;
    }
    if (start === undefined) continue;
    const selected = rendered.text.slice(start, end);
    const quote = selected.trim();
    if (quote === "") continue;
    // The selection also has words of something else, such as the next message.
    if (withoutSpace(selection.toString()) !== withoutSpace(quote)) return undefined;
    start += selected.length - selected.trimStart().length;
    return { entryId: reply.dataset["entry"] ?? null, start, end: start + quote.length, quote, ...describePlace({ text: rendered.text, quote, start }) };
  }
  return undefined;
}

/** Later ones are drawn over earlier ones. The styles are in style.css. */
const layers = ["comment", "comment-overlap", "comment-open", "source"] as const;

/** Colours text without touching the elements that React owns, so nothing moves. Returns how to take it away again. */
export function paint(layer: (typeof layers)[number], ranges: Range[]) {
  let highlight = CSS.highlights.get(layer);
  if (!highlight) {
    highlight = new Highlight();
    highlight.priority = layers.indexOf(layer);
    CSS.highlights.set(layer, highlight);
  }
  for (const range of ranges) highlight.add(range);
  return () => {
    for (const range of ranges) highlight.delete(range);
  };
}

export function paintedAt(x: number, y: number) {
  return CSS.highlights.highlightsFromPoint(x, y).flatMap(({ highlight, ranges }) => (highlight === CSS.highlights.get("comment") ? ranges : []));
}
