import type { SessionButton } from "./session-selection.tsx";
import { useShortcuts } from "./ui/keys.ts";
import type { Discussion } from "@octave/contracts";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { dragBy, insertRows, shiftOf, startDrag, stepRows, type RowDrag } from "./row-drag.ts";
import { brainstormOf, type Parents } from "./session-families.ts";
import { SessionGroup } from "./session-group.tsx";

interface Props {
  onOrder: (ids: string[]) => void;
  discussions: Discussion[];
  parents: Parents;
  order: string[] | undefined;
  onSelect: (id: string) => void;
  selectedId: string | undefined;
  sessionButton: SessionButton;
  isSelected: (id: string) => boolean;
  actions: (discussion: Discussion) => ReactNode;
  drafts: (discussion: Discussion) => ReactNode;
  /** Goes below the row and its sessions. */
  below: (discussion: Discussion) => ReactNode;
  children: (discussion: Discussion, collapsed?: boolean) => ReactNode;
}

interface Press {
  pointer: number;
  startX: number;
  startY: number;
  moving: boolean;
  rows: RowDrag;
  /** Rows with a gap below them, which the outline of a selection does not cross. */
  apart: ReadonlySet<string>;
}

/** Held rows follow the pointer at once and glide only toward each other. */
function rowStyle(id: string, { moving, rows }: Press) {
  if (!moving) return undefined;
  const gather = rows.gather.get(id);
  if (gather === undefined) return { translate: `0 ${shiftOf(rows, id)}px` };
  return { translate: `0 ${gather}px`, transform: `translateY(${rows.top - rows.home}px)` };
}

function joins(id: string, { moving, rows: { held }, apart }: Press) {
  const index = held.indexOf(id);
  if (!moving || index < 0) return undefined;
  const above = index > 0 && !apart.has(held[index - 1]!);
  const below = index < held.length - 1 && !apart.has(id);
  return [above && "above", below && "below"].filter(Boolean).join(" ") || undefined;
}

function navigateRows(event: ReactKeyboardEvent<HTMLUListElement>) {
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || !event.key.startsWith("Arrow")) return;
  const target = event.target;
  if (!(target instanceof HTMLButtonElement) || !target.matches(".discussion, .draft-brief, .session-toggle")) return;
  event.preventDefault();
  const group = target.closest(".sessions")?.parentElement ?? target.closest("li");
  const parent = group?.querySelector<HTMLButtonElement>(".discussion");
  if (!parent) return;
  const toggle = group?.querySelector<HTMLButtonElement>(".session-toggle");
  if (event.key === "ArrowLeft") {
    if (target.closest(".sessions")) parent.focus();
    else if (toggle?.ariaExpanded === "true") toggle.click();
  } else if (event.key === "ArrowRight") {
    if (toggle?.ariaExpanded === "false") flushSync(() => toggle.click());
    group?.querySelector<HTMLButtonElement>(".sessions :is(.discussion, .draft-brief)")?.focus();
  } else {
    const visible = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(":is(.discussion, .draft-brief):not([inert] *)"));
    const index = visible.indexOf(target === toggle ? parent : target);
    visible[index + (event.key === "ArrowUp" ? -1 : 1)]?.focus();
  }
}

export function DiscussionList({ onOrder, discussions, parents, order, selectedId, onSelect, actions, drafts, sessionButton, isSelected, below, children }: Props) {
  const positions = new Map(order?.map((id, index) => [id, index]));
  // Only rank current members. New discussions precede the saved order.
  const ordered = discussions.toSorted((a, b) => (positions.get(a.id) ?? -1) - (positions.get(b.id) ?? -1));
  const members = new Set(ordered.map(({ id }) => id));
  // Keep standalone work and sessions whose brainstorm is closed in the root list.
  const groups = Map.groupBy(ordered, ({ id }) => {
    const parent = brainstormOf(id, parents);
    return parent && members.has(parent) ? parent : null;
  });
  const rows = groups.get(null) ?? [];
  const ids = rows.map(({ id }) => id);
  const list = useRef<HTMLUListElement>(null);
  const [drag, setDrag] = useState<Press>();
  // The measured places no longer fit once a session arrives or closes.
  if (drag && drag.rows.ids.join() !== ids.join()) setDrag(undefined);
  const suppressClick = useRef(false);
  useShortcuts("interaction", drag ? [{ key: "Escape", editing: true, run: () => settle() }] : []);
  const movable = rows.length > 1;

  useEffect(() => {
    if (!drag) return;
    const cancel = () => settle();
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("blur", cancel);
    };
  }, [drag?.pointer]);

  /** A selected row takes the other selected rows of this list along. */
  function heldWith(id: string) {
    return isSelected(id) ? isSelected : (other: string) => other === id;
  }

  // Neighbors use translate for their slot and animate only the remaining distance
  // with transform. On drop the DOM takes over the slot without disturbing that animation.
  function moveRows(selector: string, update: () => void, timing: KeyframeAnimationOptions) {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      flushSync(update);
      return;
    }
    const items = Array.from(list.current!.querySelectorAll(selector));
    const positions = items.map(item => ({ item, top: item.getBoundingClientRect().top }));
    flushSync(update);
    const changed = positions.filter(({ item, top }) => Math.abs(item.getBoundingClientRect().top - top) > 0.01);
    for (const { item } of changed) {
      for (const animation of item.getAnimations()) animation.cancel();
    }
    const moves = changed.map(({ item, top }) => ({ item, delta: top - item.getBoundingClientRect().top }));
    for (const { item, delta } of moves) {
      if (delta) item.animate([{ transform: `translateY(${delta}px)` }, { transform: "none" }], timing);
    }
  }

  /** Ends a drag or a keyboard move. Without a new order, every row returns to its place. */
  function settle(next = ids) {
    moveRows(":scope > li:not(.insertion)", () => {
      setDrag(undefined);
      if (next.join() !== ids.join()) onOrder(next.flatMap((id) => [id, ...(groups.get(id) ?? []).map((child) => child.id)]));
    }, { duration: 160, easing: "ease-out" });
  }

  return (
    <ul className="discussion-list" ref={list} onKeyDown={navigateRows} data-moving={drag?.moving || undefined}>
      {rows.map((discussion) => {
        const held = drag?.rows.held.includes(discussion.id);
        const sessions = groups.get(discussion.id) ?? [];
        return (
          <li key={discussion.id} className={held ? "held" : undefined} data-joins={drag && joins(discussion.id, drag)} style={drag && rowStyle(discussion.id, drag)}>
            <SessionGroup
              rowEvents={{
                onClickCapture: event => {
                  if (event.detail && suppressClick.current) {
                    event.preventDefault();
                    event.stopPropagation();
                  }
                },
                onPointerDown: (event) => {
                  if (!event.isPrimary || event.button !== 0) return;
                  suppressClick.current = false;
                  if (!movable || !(event.target instanceof Element) || event.target.closest("[popover]")) return;
                  const items = Array.from(list.current!.children);
                  // The gap below an open group travels with it.
                  const gaps = items.map(item => parseFloat(getComputedStyle(item).marginBottom));
                  const measured = startDrag(ids, items.map((item, index) => item.getBoundingClientRect().height + gaps[index]!), discussion.id, heldWith(discussion.id));
                  for (const id of measured.held) {
                    for (const animation of items[ids.indexOf(id)]!.getAnimations()) animation.cancel();
                  }
                  // Preserve the original button's click when the press never becomes a drag.
                  const origin = event.target.closest("button") ?? event.currentTarget;
                  origin.setPointerCapture(event.pointerId);
                  setDrag({ pointer: event.pointerId, startX: event.clientX, startY: event.clientY, moving: false, rows: measured, apart: new Set(ids.filter((_, index) => gaps[index]! > 0)) });
                },
                onPointerMove: (event) => {
                  if (!drag || drag.pointer !== event.pointerId) return;
                  const dy = event.clientY - drag.startY;
                  if (!drag.moving && Math.hypot(event.clientX - drag.startX, dy) < 5) return;
                  suppressClick.current = true;
                  const rows = dragBy(drag.rows, dy);
                  const move = () => setDrag({ ...drag, moving: true, rows });
                  if (drag.moving && rows.to === drag.rows.to) move();
                  else moveRows(":scope > li:not(.held, .insertion)", move, {
                    duration: 150, easing: getComputedStyle(list.current!).getPropertyValue("--ease-out"),
                  });
                },
                onPointerUp: (event) => {
                  if (drag?.pointer !== event.pointerId) return;
                  if (drag.moving) settle(insertRows(drag.rows.others, drag.rows.held, drag.rows.to));
                  else setDrag(undefined);
                },
                onLostPointerCapture: () => {
                  if (drag) settle();
                },
              }}
              parent={discussion}
              actions={actions}
              drafts={drafts}
              sessionButton={sessionButton}
              sessions={sessions}
              selectedId={selectedId}
              onSelect={onSelect}
              render={children}
            >
              {(selectParent, collapsed, representsSelection) => (
                <button
                  className="discussion"
                  aria-current={representsSelection || discussion.id === selectedId}
                  aria-keyshortcuts={movable ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
                  {...sessionButton(discussion.id, selectParent)}
                  onKeyDown={(event) => {
                    if (drag || !event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
                    event.preventDefault();
                    settle(stepRows(ids, discussion.id, heldWith(discussion.id), event.key === "ArrowUp" ? -1 : 1));
                    event.currentTarget.focus({ preventScroll: true });
                  }}
                >
                  {children(discussion, collapsed)}
                </button>
              )}
            </SessionGroup>
            {below(discussion)}
          </li>
        );
      })}
      {drag?.moving && <li aria-hidden="true" className="insertion" style={{ top: drag.rows.slots[drag.rows.to] }} />}
    </ul>
  );
}
