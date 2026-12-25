import { splitLines, type CodeComment, type CodeCommentState, type FileContent, type ReviewFile, type ReviewSide, type ReviewView } from "@octave/contracts";
import { memo, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { buildRows, foldRows, isInRange, rangeBetween, type Gap, type LineRange, type Row } from "./diff.ts";
import { Comment, type Notes } from "./notes.tsx";

/** The browser skips drawing blocks that are out of view, so a long file stays quick. */
const blockSize = 100;
/** A press on code only becomes a drag after this many pixels, so a click does nothing by accident. */
const dragDistance = 4;
const scrollEdge = 28;

export interface FileLines {
  original: string[] | undefined;
  current: string[] | undefined;
}

const linesOf = (content: FileContent) => (content.type === "text" || content.type === "link" ? splitLines(content.text) : content.type === "absent" ? [] : undefined);
export const linesOfFile = ({ original, current }: ReviewFile): FileLines => ({ original: linesOf(original), current: linesOf(current) });

const isOnScreen = (lines: FileLines, { side, start, end, excerpt }: CodeComment) => lines[side]?.slice(start - 1, end).join("\n") === excerpt;

interface Selection {
  anchor: number;
  head: number;
  side: ReviewSide | undefined;
}

interface CodeViewProps {
  lines: FileLines;
  view: ReviewView;
  comments: CodeComment[];
  states: Record<string, CodeCommentState>;
  notes: Notes;
  /** Stands above the lines and scrolls with them. */
  children: ReactNode;
  onSelect: (range: LineRange, excerpt: string) => Promise<void> | void;
}

export function CodeView({ lines, view, comments, states, notes, children, onSelect }: CodeViewProps) {
  const pane = useRef<HTMLDivElement>(null);
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const [selection, setSelection] = useState<Selection>();
  const drag = useRef<{ selection: Selection; x: number; y: number; isMoving: boolean; pointer: { x: number; y: number }; frame: number }>(undefined);

  const allRows = useMemo(() => buildRows(lines.original, lines.current, view), [lines, view]);
  // Under the last of its lines. One whose lines look different now stands above the file, with its own copy of them.
  const placed = useMemo(() => comments.filter((comment) => isOnScreen(lines, comment) && allRows.some((row) => row[comment.side] === comment.end)), [comments, lines, allRows]);
  const detached = comments.filter((comment) => !placed.includes(comment));
  // Each look at the disk brings a new list of the same comments. Only other places may give other rows, because those end a selection.
  const places = JSON.stringify(placed.map(({ side, start, end }) => ({ side, start, end })));
  const rows = useMemo(() => {
    const ranges = JSON.parse(places) as LineRange[];
    return view === "current" ? allRows : foldRows(allRows, (row) => ranges.some((range) => isInRange(row, range)), unfolded);
  }, [allRows, view, places, unfolded]);
  const attached = useMemo(() => Map.groupBy(placed, (comment) => rows.findIndex((row) => row.kind !== "gap" && row[comment.side] === comment.end)), [placed, rows]);
  // Where the last selection was means nothing in other rows.
  useLayoutEffect(() => setSelection(undefined), [rows]);
  const range = selection ? rangeBetween(rows, selection.anchor, selection.head, selection.side) : notes.open && placed.includes(notes.open) ? notes.open : undefined;

  useKeptPlace(pane, view, rows);

  const finish = ({ anchor, head, side }: Selection) => {
    const chosen = rangeBetween(rows, anchor, head, side);
    if (!chosen) return setSelection(undefined);
    // The lines stay marked until their note is open, so the mark does not blink.
    void Promise.resolve(onSelect(chosen, lines[chosen.side]!.slice(chosen.start - 1, chosen.end).join("\n"))).finally(() => setSelection(undefined));
  };

  /** The row under a point, or the closest one that is in view. */
  const rowAt = (y: number) => {
    const { left, top, bottom } = pane.current!.getBoundingClientRect();
    const inside = Math.min(bottom - 2, Math.max(top + 1, y));
    // Between two rows can be a comment or folded lines.
    for (let distance = 0; distance < bottom - top; distance += 6) {
      for (const at of [inside - distance, inside + distance]) {
        const row = at > top && at < bottom ? document.elementFromPoint(left + 8, at)?.closest<HTMLElement>("[data-row]") : undefined;
        if (row) return Number(row.dataset["row"]);
      }
    }
    return undefined;
  };

  const follow = () => {
    const current = drag.current;
    if (!current) return;
    const { x, y } = current.pointer;
    if (!current.isMoving && Math.hypot(x - current.x, y - current.y) < dragDistance) return;
    current.isMoving = true;
    const head = rowAt(y);
    if (head === undefined || (head === current.selection.head && head !== current.selection.anchor)) return;
    current.selection = { ...current.selection, head };
    setSelection(current.selection);
  };

  /** Keeps going while the pointer rests at an edge. */
  const scrollAtEdge = () => {
    const current = drag.current;
    if (!current) return;
    const { top, bottom } = pane.current!.getBoundingClientRect();
    const { y } = current.pointer;
    const speed = y < top + scrollEdge ? y - top - scrollEdge : y > bottom - scrollEdge ? y - bottom + scrollEdge : 0;
    if (current.isMoving && speed !== 0) {
      pane.current!.scrollTop += Math.max(-24, Math.min(24, speed / 2));
      follow();
    }
    current.frame = requestAnimationFrame(scrollAtEdge);
  };

  const stop = () => {
    if (drag.current) cancelAnimationFrame(drag.current.frame);
    drag.current = undefined;
  };

  const pointer = {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      const target = event.target as Element;
      const row = target.closest<HTMLElement>("[data-row]");
      if (event.button !== 0 || !row) return;
      // Focus stays with the keyboard's place, and no text is selected beside the marked lines.
      event.preventDefault();
      const anchor = Number(row.dataset["row"]);
      const side = view === "current" ? "current" : ((target.closest<HTMLElement>("[data-side]")?.dataset["side"] as ReviewSide | undefined) ?? undefined);
      const isNumber = target.closest(".number") !== null;
      const started: Selection = { anchor, head: anchor, side };
      drag.current = { selection: started, x: event.clientX, y: event.clientY, isMoving: isNumber, pointer: { x: event.clientX, y: event.clientY }, frame: 0 };
      event.currentTarget.setPointerCapture(event.pointerId);
      if (isNumber) setSelection(started);
      scrollAtEdge();
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      if (!drag.current) return;
      drag.current.pointer = { x: event.clientX, y: event.clientY };
      follow();
    },
    onPointerUp: () => {
      const current = drag.current;
      stop();
      if (current?.isMoving) finish(current.selection);
    },
    onPointerCancel: () => {
      stop();
      setSelection(undefined);
    },
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget || event.metaKey || event.ctrlKey || event.altKey) return;
    const isSplit = view === "split";
    if (event.key === "Escape" && selection) setSelection(undefined);
    else if (event.key === "Enter" && selection) finish(selection);
    else if (isSplit && (event.key === "ArrowLeft" || event.key === "ArrowRight") && selection) setSelection({ ...selection, side: event.key === "ArrowLeft" ? "original" : "current" });
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const step = event.key === "ArrowDown" ? 1 : -1;
      let head = selection ? selection.head + step : rowAt(0);
      while (head !== undefined && rows[head]?.kind === "gap") head += step;
      if (head === undefined || !rows[head]) return event.preventDefault();
      setSelection({ anchor: event.shiftKey && selection ? selection.anchor : head, head, side: selection?.side ?? (view === "unified" ? undefined : "current") });
      pane.current!.querySelector(`[data-row="${head}"]`)?.scrollIntoView({ block: "nearest" });
    } else return;
    event.preventDefault();
  };

  const blocks: ReactNode[] = [];
  for (let start = 0; start < rows.length; start += blockSize) {
    const part = rows.slice(start, start + blockSize);
    const isMarked = range !== undefined && part.some((row) => row.kind !== "gap" && isInRange(row, range));
    const isNoted = part.some((_, index) => attached.has(start + index));
    blocks.push(
      <Block
        key={start}
        rows={rows}
        start={start}
        lines={lines}
        view={view}
        // Only what concerns this block, so marking lines does not draw a whole file again.
        range={isMarked ? range : undefined}
        attached={isNoted ? attached : undefined}
        states={isNoted ? states : undefined}
        notes={isNoted ? notes : undefined}
        onUnfold={setUnfolded}
      />,
    );
  }

  return (
    <div ref={pane} className="code-pane" tabIndex={0} role="region" aria-label="Code" onKeyDown={onKeyDown} onBlur={() => !drag.current && setSelection(undefined)}>
      {children}
      {detached.length > 0 && (
        <div className="detached">
          {detached.map((comment) => (
            <Comment key={comment.id} comment={comment} notes={notes} state={states[comment.id]} isDetached />
          ))}
        </div>
      )}
      <div className={`code ${view}`} data-testid="code" {...pointer}>
        {view === "split" && rows.length > 0 && (
          <div className="sides" aria-hidden>
            <span>Original</span>
            <span>Current</span>
          </div>
        )}
        {blocks}
      </div>
    </div>
  );
}

interface BlockProps {
  rows: (Row | Gap)[];
  start: number;
  lines: FileLines;
  view: ReviewView;
  range: LineRange | undefined;
  attached: Map<number, CodeComment[]> | undefined;
  states: Record<string, CodeCommentState> | undefined;
  notes: Notes | undefined;
  onUnfold: (change: (unfolded: ReadonlySet<string>) => ReadonlySet<string>) => void;
}

const Block = memo(function Block({ rows, start, lines, view, range, attached, states, notes, onUnfold }: BlockProps) {
  const part = rows.slice(start, start + blockSize);
  return (
    // A note has another height than the lines it replaces in an estimate, and has to be in view when it opens.
    <div className="block" style={{ containIntrinsicBlockSize: `auto ${part.length * 20}px`, ...(attached && { contentVisibility: "visible" }) }}>
      {part.map((row, offset) => {
        if (row.kind === "gap") {
          return (
            <button key={`gap-${row.key}`} className="gap" onClick={() => onUnfold((unfolded) => new Set(unfolded).add(row.key))}>
              Show {row.count} unchanged lines
            </button>
          );
        }
        const index = start + offset;
        return (
          <div key={index} className="line-group">
            <Line row={row} index={index} lines={lines} view={view} range={range} />
            {attached?.get(index)?.map((comment) => (
              <Comment key={comment.id} comment={comment} notes={notes!} state={states?.[comment.id]} isDetached={false} />
            ))}
          </div>
        );
      })}
    </div>
  );
});

const signs = { same: "", old: "−", new: "+" };

function Line({ row, index, lines, view, range }: { row: Row; index: number; lines: FileLines; view: ReviewView; range: LineRange | undefined }) {
  const textOf = (side: ReviewSide) => {
    const number = row[side];
    // A line without a character would have no height.
    return number === null ? "" : lines[side]![number - 1] || "\u200B";
  };
  if (view === "split") {
    const half = (side: ReviewSide) => {
      const number = row[side];
      const kind = number === null ? "empty" : row.kind === "same" ? "same" : side === "original" ? "old" : "new";
      return (
        <div className={`half ${kind} ${range?.side === side && isInRange(row, range) ? "marked" : ""}`} data-side={side}>
          <span className="number">{number}</span>
          <span className="sign">{kind === "empty" ? "" : signs[kind]}</span>
          <code>{textOf(side)}</code>
        </div>
      );
    };
    return (
      <div className="line" data-row={index}>
        {half("original")}
        {half("current")}
      </div>
    );
  }
  const kind = row.kind === "pair" ? "same" : row.kind;
  return (
    <div className={`line ${kind} ${isInRange(row, range) ? "marked" : ""}`} data-row={index}>
      {view === "unified" && <span className="number">{row.original}</span>}
      <span className="number">{row.current ?? (view === "current" ? row.original : null)}</span>
      {view === "unified" && <span className="sign">{signs[kind]}</span>}
      <code>{textOf(row.current === null ? "original" : "current")}</code>
    </div>
  );
}

/** Another view shows the same place of the file, so a comparison starts where the reading stopped. */
function useKeptPlace(pane: { current: HTMLDivElement | null }, view: ReviewView, rows: (Row | Gap)[]) {
  const place = useRef<{ view: ReviewView; row: Row; top: number }>(undefined);
  const latest = useRef(rows);

  useLayoutEffect(() => {
    latest.current = rows;
    const last = place.current;
    if (!last || last.view === view) return;
    const find = (side: ReviewSide) => (last.row[side] === null ? -1 : rows.findIndex((row) => row.kind !== "gap" && row[side] !== null && row[side]! >= last.row[side]!));
    const index = last.row.current === null ? find("original") : find("current");
    const go = () => {
      const element = pane.current?.querySelector(`[data-row="${index}"]`);
      if (element) pane.current!.scrollTop += element.getBoundingClientRect().top - pane.current!.getBoundingClientRect().top - last.top;
    };
    go();
    // Blocks above have their real height only once they were drawn.
    const frame = requestAnimationFrame(go);
    return () => cancelAnimationFrame(frame);
  }, [view, rows]);

  useLayoutEffect(() => {
    const element = pane.current!;
    const remember = () => {
      if (element.scrollTop < 2) {
        place.current = undefined;
        return;
      }
      const { left, top } = element.getBoundingClientRect();
      for (let at = top + 40; at < top + element.clientHeight; at += 10) {
        const found = document.elementFromPoint(left + 8, at)?.closest<HTMLElement>("[data-row]");
        const row = found && latest.current[Number(found.dataset["row"])];
        if (!row || row.kind === "gap") continue;
        place.current = { view, row, top: found.getBoundingClientRect().top - top };
        return;
      }
    };
    element.addEventListener("scroll", remember, { passive: true });
    return () => element.removeEventListener("scroll", remember);
  }, [view]);
}

