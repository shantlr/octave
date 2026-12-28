import type { designFlows, DesignRevision } from "@octave/contracts";
import type { CanvasLayout, Rect } from "./canvas-layout.ts";

type Flow = ReturnType<typeof designFlows>["flows"][number];

/** In pixels of the canvas at 100%. The styles keep to the same numbers. */
const head = 36;
const heading = 22;
const cardTop = 86;
const cardHeight = 250;
const entryHeight = 124;
/** What a second line of the title adds. */
const secondLine = 19;
const lineLength = 27;
/** Its second row of buttons. */
const ownRow = 34;
/** Where the arrow meets a card, in the middle of its picture and the space around it. */
const arrow = { top: 122, height: 10 } as const;
const branch = { left: 14, inset: 28.5, top: 26, label: 24, gap: 16 } as const;
const betweenFlows = { line: 32, next: 57 } as const;

/** One place on the canvas. A screen that two flows share has a place in each of them. */
export interface PlacedDesign {
  key: string;
  revision: DesignRevision;
  card: Rect;
}

export interface PlacedStep extends PlacedDesign {
  /** Of this step in this flow. Its history opens by the same key. */
  key: string;
  step: Flow["steps"][number];
  number: number;
  heading: Rect;
  /** All designs of the screen, while they are shown. */
  history: { line: Rect; entries: PlacedDesign[] } | undefined;
  /** To the next step. */
  link: Rect | undefined;
}

export interface PlacedFlow {
  name: string;
  head: Rect;
  /** Between this flow and the one before it. */
  divider: Rect | undefined;
  steps: PlacedStep[];
}

export interface FlowLayout extends CanvasLayout {
  flows: PlacedFlow[];
}

const keyOf = (...parts: string[]) => JSON.stringify(parts);
export const stepKey = (flow: string, screenId: string) => keyOf(flow, screenId);
export const historyKey = (flow: string, screenId: string, revisionId: string) => keyOf(flow, screenId, revisionId);

/** The button for the other designs has a row of its own while the design in the flow can be approved and set aside. */
export const hasOwnRow = ({ options, current, approved }: Flow["steps"][number]) => options.length > 1 && approved !== current;

/** Alternatives first and the direction in the flow last, each with its newest revision first. */
export function historyOf({ options, current }: Flow["steps"][number]) {
  const directions = [...Map.groupBy(options, ({ directionId }) => directionId).values()];
  return directions
    .toSorted((a, b) => Number(a.includes(current)) - Number(b.includes(current)))
    .flatMap((revisions) => revisions.toSorted((a, b) => b.number - a.number));
}

/**
 * Every flow in a row of its own, with its headings, screens, transitions and open histories.
 * Everything is part of one picture, so a camera moves all of it together.
 */
export function layoutFlows(flows: readonly Flow[], { horizontal, open, focus }: { horizontal: boolean; open: ReadonlySet<string>; focus?: string | undefined }): FlowLayout {
  const cardWidth = horizontal ? 250 : 300;
  const gap = horizontal ? 145 : 88;
  const cards = new Map<string, Rect>();
  const shown = focus === undefined ? flows : flows.filter(({ name }) => name === focus);
  const longest = Math.max(1, ...shown.map(({ steps }) => steps.length));
  const width = horizontal ? longest * (cardWidth + gap) - gap : cardWidth;
  let bottom = 0;

  const placed = shown.map(({ name, steps }, index): PlacedFlow => {
    const top = index === 0 ? 0 : bottom + betweenFlows.next;
    const divider = index === 0 ? undefined : { x: 0, y: bottom + betweenFlows.line, width, height: 1 };
    let [x, y] = [0, top + head + 16];
    const result = steps.map((step, position): PlacedStep => {
      const key = stepKey(name, step.id);
      const isTall = step.current.title.length > lineLength;
      const card = { x, y: y + cardTop - head - 16, width: cardWidth, height: cardHeight + (isTall ? secondLine : 0) + (hasOwnRow(step) ? ownRow : 0) };
      cards.set(key, card);
      const placedHeading = { x, y, width: card.width, height: heading };
      let end = card.y + card.height;

      let history: PlacedStep["history"];
      if (open.has(key) && step.options.length > 1) {
        let next = end + branch.top;
        const entries = historyOf(step).map((revision): PlacedDesign => {
          const entry = { x: x + branch.inset, y: next + branch.label, width: card.width - branch.inset, height: entryHeight };
          const entryKey = historyKey(name, step.id, revision.id);
          cards.set(entryKey, entry);
          next = entry.y + entry.height + branch.gap;
          return { key: entryKey, revision, card: entry };
        });
        history = { line: { x: x + branch.left, y: end, width: 0, height: next - branch.gap - end }, entries };
        end = next + (horizontal ? 0 : 15);
      }

      const isLast = position === steps.length - 1;
      const link = isLast ? undefined : horizontal ? { x: x + card.width, y: card.y + arrow.top, width: gap, height: arrow.height } : { x, y: end, width: card.width, height: gap };
      bottom = Math.max(position === 0 ? 0 : bottom, end);
      if (horizontal) x += card.width + gap;
      else y = end + gap;
      return { key, step, revision: step.current, number: position + 1, heading: placedHeading, card, history, link };
    });
    return { name, head: { x: 0, y: top, width, height: head }, divider, steps: result };
  });
  return { cards, size: { width, height: bottom }, flows: placed, arrangement: keyOf(horizontal ? "horizontal" : "vertical", focus ?? ""), history: [...open].sort().join() };
}
