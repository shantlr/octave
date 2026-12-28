import type { SessionButton } from "./session-selection.tsx";
import { useShortcuts } from "./ui/keys.ts";
import type { Discussion, Implementation } from "@octave/contracts";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { isActiveImplementation } from "./implementation/words.ts";
import { SessionGroup } from "./session-group.tsx";

interface Props {
  onOrder: (ids: string[]) => void;
  discussions: Discussion[];
  byDiscussion: ReadonlyMap<string, Implementation>;
  hasUnreadImplementation: (id: string) => boolean;
  order: string[] | undefined;
  onSelect: (id: string) => void;
  selectedId: string | undefined;
  sessionButton: SessionButton;
  actions: (discussion: Discussion) => ReactNode;
  children: (discussion: Discussion, collapsed?: boolean) => ReactNode;
}

interface Drag {
  pointer: number;
  start: number;
  height: number;
  tops: number[];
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

function navigateRows(event: ReactKeyboardEvent<HTMLUListElement>) {
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || !event.key.startsWith("Arrow")) return;
  const target = event.target;
  if (!(target instanceof HTMLButtonElement) || !target.matches(".discussion, .session-toggle")) return;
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
    group?.querySelector<HTMLButtonElement>(".sessions .discussion")?.focus();
  } else {
    const visible = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".discussion:not([inert] *)"));
    const index = visible.indexOf(target === toggle ? parent : target);
    visible[index + (event.key === "ArrowUp" ? -1 : 1)]?.focus();
  }
}

export function DiscussionList({ onOrder, discussions, byDiscussion, hasUnreadImplementation, order, selectedId, onSelect, actions, sessionButton, children }: Props) {
  const positions = new Map(order?.map((id, index) => [id, index]));
  // Only rank current members. New discussions precede the saved order.
  const ordered = discussions.toSorted((a, b) => (positions.get(a.id) ?? -1) - (positions.get(b.id) ?? -1));
  const members = new Set(ordered.map(({ id }) => id));
  // Keep standalone work and sessions whose brainstorm is closed in the root list.
  const groups = Map.groupBy(ordered, ({ id }) => {
    const parent = byDiscussion.get(id)?.planningDiscussionId;
    return parent && members.has(parent) && !byDiscussion.has(parent) ? parent : null;
  });
  const rows = groups.get(null) ?? [];
  const list = useRef<HTMLUListElement>(null);
  const [drag, setDrag] = useState<Drag>();
  const suppressClick = useRef(false);
  useShortcuts("interaction", drag ? [{ key: "Escape", editing: true, run: () => setDrag(undefined) }] : []);
  const movable = rows.length > 1;

  useEffect(() => {
    if (!drag) return;
    const cancel = () => setDrag(undefined);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("blur", cancel);
    };
  }, [drag?.pointer]);

  function finish(from: number, to: number) {
    const items = Array.from(list.current!.querySelectorAll(":scope > li:not(.insertion)"));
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
      if (from !== to) onOrder(ids.flatMap((id) => [id, ...(groups.get(id) ?? []).map((child) => child.id)]));
    });
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      items.forEach((item, index) => {
        const delta = tops[index]! - item.getBoundingClientRect().top;
        if (delta) item.animate([{ transform: `translateY(${delta}px)` }, { transform: "none" }], { duration: 160, easing: "ease-out" });
      });
    }
  }

  return (
    <ul className="discussion-list" ref={list} onKeyDown={navigateRows} data-moving={drag?.moving || undefined}>
      {rows.map((discussion, index) => {
        const held = drag?.from === index;
        const shift = rowOffset(index, drag);
        const sessions = groups.get(discussion.id) ?? [];
        const active = sessions.filter(({ id }) => isActiveImplementation(byDiscussion.get(id)!));
        return (
          <li key={discussion.id} className={held ? "held" : undefined} style={{ transform: shift ? `translateY(${shift}px)` : undefined }}>
            <SessionGroup
              parent={discussion}
              hasUnread={hasUnreadImplementation(discussion.id)}
              actions={actions}
              sessionButton={sessionButton}
              sessions={sessions}
              active={active}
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
                  onClickCapture={event => {
                    if (event.detail && suppressClick.current) event.stopPropagation();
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
                    for (const animation of event.currentTarget.closest("li")!.getAnimations()) animation.cancel();
                    event.currentTarget.setPointerCapture(event.pointerId);
                    const heights = Array.from(list.current!.children, (item) => item.getBoundingClientRect().height);
                    const tops = [0];
                    for (const height of heights) tops.push(tops.at(-1)! + height);
                    setDrag({ tops, pointer: event.pointerId, start: event.clientY, height: heights[index]!, from: index, to: index, offset: 0, moving: false });
                  }}
                  onPointerMove={(event) => {
                    if (!drag || drag.pointer !== event.pointerId) return;
                    const dy = event.clientY - drag.start;
                    if (!drag.moving && Math.abs(dy) < 4) return;
                    suppressClick.current = true;
                    // Measure against the original slots, never an animated neighbor.
                    const start = drag.tops[drag.from]!;
                    const offset = Math.max(-start, Math.min(dy, drag.tops.at(-1)! - drag.height - start));
                    const edge = start + offset + (offset > 0 ? drag.height : 0);
                    let to = drag.from;
                    while (to > 0 && edge < (drag.tops[to - 1]! + drag.tops[to]!) / 2) to--;
                    while (to < rows.length - 1 && edge >= (drag.tops[to + 1]! + drag.tops[to + 2]!) / 2) to++;
                    setDrag({ ...drag, moving: true, offset, to });
                  }}
                  onPointerUp={(event) => {
                    if (drag?.pointer !== event.pointerId) return;
                    if (drag.moving) finish(drag.from, drag.to);
                    else setDrag(undefined);
                  }}
                  onLostPointerCapture={() => setDrag(undefined)}
                >
                  {children(discussion, collapsed)}
                </button>
              )}
            </SessionGroup>
          </li>
        );
      })}
      {drag?.moving && <li aria-hidden="true" className="insertion" style={{ top: drag.to > drag.from ? drag.tops[drag.to + 1]! - drag.height : drag.tops[drag.to] }} />}
    </ul>
  );
}
