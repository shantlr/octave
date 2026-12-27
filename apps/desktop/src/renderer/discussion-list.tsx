import type { Discussion } from "@octave/contracts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";

interface Props {
  onOrder: (ids: string[]) => void;
  discussions: Discussion[];
  order: string[] | undefined;
  onSelect: (id: string) => void;
  selectedId: string | undefined;
  children: (discussion: Discussion) => ReactNode;
}

interface Drag {
  pointer: number;
  start: number;
  height: number;
  from: number;
  to: number;
  offset: number;
  moving: boolean;
}

function rowOffset(index: number, drag?: Drag) {
  if (!drag) return 0;
  if (index === drag.from) return drag.offset;
  if (index > drag.from && index <= drag.to) return -drag.height;
  if (index < drag.from && index >= drag.to) return drag.height;
  return 0;
}

export function DiscussionList({ onOrder, discussions, order, selectedId, onSelect, children }: Props) {
  const positions = new Map(order?.map((id, index) => [id, index]));
  // Only rank current members. New discussions precede the saved order.
  const rows = discussions.toSorted((a, b) => (positions.get(a.id) ?? -1) - (positions.get(b.id) ?? -1));
  const list = useRef<HTMLUListElement>(null);
  const [drag, setDrag] = useState<Drag>();
  const suppressClick = useRef(false);
  const movable = rows.length > 1;

  useEffect(() => {
    if (!drag) return;
    const cancel = () => setDrag(undefined);
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel();
    };
    window.addEventListener("keydown", escape);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", escape);
      window.removeEventListener("blur", cancel);
    };
  }, [drag?.pointer]);

  function finish(from: number, to: number) {
    const items = Array.from(list.current!.querySelectorAll("li:not(.insertion)"));
    const tops = items.map((item) => item.getBoundingClientRect().top);
    for (const item of items) {
      for (const animation of item.getAnimations()) animation.cancel();
    }
    const ids = rows.map(({ id }) => id);
    ids.splice(to, 0, ids.splice(from, 1)[0]!);
    // Keep each row at its current visual position across the DOM reorder,
    // including neighbors still gliding when the pointer was released.
    flushSync(() => {
      setDrag(undefined);
      if (from !== to) onOrder(ids);
    });
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      items.forEach((item, index) => {
        const delta = tops[index]! - item.getBoundingClientRect().top;
        if (delta) item.animate([{ transform: `translateY(${delta}px)` }, { transform: "none" }], { duration: 160, easing: "ease-out" });
      });
    }
  }

  return (
    <ul className="discussion-list" ref={list} data-moving={drag?.moving || undefined}>
      {rows.map((discussion, index) => {
        const held = drag?.from === index;
        const shift = rowOffset(index, drag);
        return (
          <li key={discussion.id} className={held ? "held" : undefined} style={{ transform: shift ? `translateY(${shift}px)` : undefined }}>
            <button
              className="discussion"
              aria-current={discussion.id === selectedId}
              aria-keyshortcuts={movable ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
              onClick={(event) => {
                if (!event.detail || !suppressClick.current) onSelect(discussion.id);
              }}
              onKeyDown={(event) => {
                if (drag || !event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
                event.preventDefault();
                const to = index + (event.key === "ArrowUp" ? -1 : 1);
                if (!rows[to]) return;
                finish(index, to);
                event.currentTarget.focus({ preventScroll: true });
              }}
              onPointerDown={(event) => {
                if (!event.isPrimary || event.button !== 0) return;
                suppressClick.current = false;
                if (!movable) return;
                for (const animation of event.currentTarget.parentElement!.getAnimations()) animation.cancel();
                event.currentTarget.setPointerCapture(event.pointerId);
                setDrag({ pointer: event.pointerId, start: event.clientY, height: event.currentTarget.offsetHeight, from: index, to: index, offset: 0, moving: false });
              }}
              onPointerMove={(event) => {
                if (!drag || drag.pointer !== event.pointerId) return;
                const dy = event.clientY - drag.start;
                if (!drag.moving && Math.abs(dy) < 4) return;
                suppressClick.current = true;
                // Measure against the original slots, never an animated neighbor.
                const offset = Math.max(-drag.from * drag.height, Math.min(dy, (rows.length - 1 - drag.from) * drag.height));
                setDrag({ ...drag, moving: true, offset, to: drag.from + Math.round(offset / drag.height) });
              }}
              onPointerUp={(event) => {
                if (drag?.pointer !== event.pointerId) return;
                if (drag.moving) finish(drag.from, drag.to);
                else setDrag(undefined);
              }}
              onLostPointerCapture={() => setDrag(undefined)}
            >
              {children(discussion)}
            </button>
          </li>
        );
      })}
      {drag?.moving && <li aria-hidden="true" className="insertion" style={{ top: drag.to * drag.height }} />}
    </ul>
  );
}
