import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type DOMAttributes, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { glide } from "./glide.ts";
import { dragBy, insertRows, shiftOf, startDrag, stepRows, type RowDrag } from "./row-drag.ts";
import { useShortcuts } from "./ui/keys.ts";

interface Props extends Pick<DOMAttributes<HTMLDivElement>, "onScroll" | "onContextMenu"> {
  /** The content stays the same element during a drag, so a move renders none of it. */
  sections: { id: string; name: string; content: ReactNode }[];
  onOrder: (ids: string[]) => void;
}

interface Press {
  id: string;
  pointer: number;
  startX: number;
  startY: number;
  /** Where the pointer is now. */
  y: number;
  /** How far below the top of the project it took hold. */
  grab: number;
  scrollTop: number;
}

/** Near an edge, the list scrolls faster the closer the pointer gets, up to this many pixels in a frame of 60 Hz. */
const edge = 36;
const fastest = 12;
const isLink = (target: EventTarget) => target instanceof Element ? target.closest<HTMLButtonElement>(".project-link") : null;

export function ProjectList({ sections, onOrder, ...events }: Props) {
  const ids = sections.map(({ id }) => id);
  const movable = ids.length > 1;
  const list = useRef<HTMLDivElement>(null);
  const press = useRef<Press>(undefined);
  const suppressClick = useRef(false);
  const [drag, setDrag] = useState<RowDrag>();
  /** Stays above its neighbors until it has arrived. */
  const [landing, setLanding] = useState<{ id: string }>();
  const [announcement, setAnnouncement] = useState("");
  // The measured places no longer fit once a project arrives or goes.
  const isCurrent = drag?.ids.join() === ids.join();
  if (drag && !isCurrent) setDrag(undefined);
  useLayoutEffect(() => { press.current = undefined; }, [ids.join()]);
  useShortcuts("interaction", drag ? [{ key: "Escape", editing: true, run: () => settle() }] : []);

  const elements = () => Array.from(list.current!.children);
  const measure = (id: string) => startDrag(ids, elements().map(item => item.getBoundingClientRect().height), id, other => other === id);

  /** Keeps the held project below the pointer, wherever the list has scrolled. Only the neighbors glide. */
  function follow(rows: RowDrag) {
    const { y, grab } = press.current!;
    const root = list.current!;
    const start = root.getBoundingClientRect().top + parseFloat(getComputedStyle(root).paddingTop) - root.scrollTop;
    const next = dragBy(rows, y - grab - start - rows.home);
    const show = () => flushSync(() => setDrag(next));
    if (next.to === (drag ?? rows).to) show();
    else glide(elements().filter((_, index) => !next.held.includes(ids[index]!)), show, {
      duration: 150, easing: getComputedStyle(root).getPropertyValue("--ease-out"),
    });
    return next;
  }

  /** Ends a drag or a keyboard move. Without a new order, every project returns to its place. */
  function settle(next = ids, id = drag?.held[0], reveal?: HTMLElement) {
    press.current = undefined;
    const isMoved = next.join() !== ids.join();
    if (!id || (!drag && !isMoved)) return;
    const root = list.current!;
    const focused = document.activeElement;
    const landed = { id };
    // The browser would otherwise scroll along with a project that changed its place.
    root.style.overflowAnchor = "none";
    const moves = glide(elements(), () => {
      flushSync(() => {
        setDrag(undefined);
        setLanding(landed);
        setAnnouncement(isMoved ? `${sections.find(section => section.id === id)!.name} moved to position ${next.indexOf(id) + 1} of ${next.length}.` : "Move cancelled.");
        if (isMoved) onOrder(next);
      });
      // Moving an element in the document takes the focus from it.
      if (focused instanceof HTMLElement && root.contains(focused)) focused.focus({ preventScroll: true });
      if (!reveal) return;
      // Scrolling has to aim at its new place, not at where an earlier move still shows it.
      for (const animation of reveal.closest("section")!.getAnimations()) animation.cancel();
      reveal.scrollIntoView({ block: "nearest" });
    }, { duration: 160, easing: "ease-out" });
    requestAnimationFrame(() => requestAnimationFrame(() => { root.style.overflowAnchor = ""; }));
    void Promise.allSettled(moves.map(({ finished }) => finished)).then(() => setLanding(current => current === landed ? undefined : current));
  }

  const cancel = useEffectEvent(() => settle());
  const scroll = useEffectEvent((elapsed: number) => {
    const held = press.current;
    if (!held || !drag) return;
    const root = list.current!;
    const { top, bottom } = root.getBoundingClientRect();
    const near = held.y < top + edge ? held.y - top - edge : Math.max(0, held.y - bottom + edge);
    if (near) root.scrollTop += Math.max(-fastest, Math.min(near / 3, fastest)) * Math.min(elapsed, 50) * 0.06;
    if (root.scrollTop === held.scrollTop) return;
    held.scrollTop = root.scrollTop;
    follow(drag);
  });
  const resized = useEffectEvent(() => {
    if (!press.current || !drag) return;
    const next = measure(press.current.id);
    if (next.size !== drag.size || next.slots.join() !== drag.slots.join()) follow(next);
  });
  const isMoving = !!drag;
  useEffect(() => {
    if (!isMoving) return;
    let last = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      frame = requestAnimationFrame(step);
      scroll(now - last);
      last = now;
    });
    // A reply can add or remove a session meanwhile.
    const observer = new ResizeObserver(() => resized());
    for (const item of list.current!.children) observer.observe(item);
    const leave = () => cancel();
    window.addEventListener("blur", leave);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("blur", leave);
    };
  }, [isMoving]);

  return (
    <>
      <span className="move-announcement" aria-live="polite">{announcement}</span>
      <div className="projects" ref={list} data-moving={isMoving || undefined} {...events}>
        {sections.map(({ id, name, content }) => {
          const held = isCurrent && drag.held.includes(id);
          return (
            <section
              key={id}
              aria-label={name}
              className={held ? "held" : landing?.id === id ? "landing" : undefined}
              style={isCurrent ? { translate: `0 ${held ? drag.top - drag.home : shiftOf(drag, id)}px` } : undefined}
              onClickCapture={event => {
                if (!event.detail || !suppressClick.current) return;
                event.preventDefault();
                event.stopPropagation();
              }}
              onPointerDown={event => {
                if (!event.isPrimary || event.button !== 0) return;
                suppressClick.current = false;
                const link = isLink(event.target);
                if (!movable || !link || drag) return;
                // One that is still on its way waits for the pointer, so that it cannot slip out from under it.
                for (const animation of event.currentTarget.getAnimations()) animation.pause();
                link.setPointerCapture(event.pointerId);
                press.current = {
                  id, pointer: event.pointerId, startX: event.clientX, startY: event.clientY, y: event.clientY,
                  grab: event.clientY - event.currentTarget.getBoundingClientRect().top, scrollTop: list.current!.scrollTop,
                };
              }}
              onPointerMove={event => {
                const current = press.current;
                if (current?.pointer !== event.pointerId) return;
                current.y = event.clientY;
                if (drag) return void follow(drag);
                if (Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < 5) return;
                suppressClick.current = true;
                const rows = measure(id);
                for (const animation of event.currentTarget.getAnimations()) animation.cancel();
                follow(rows);
              }}
              onPointerUp={event => {
                const current = press.current;
                if (current?.pointer !== event.pointerId) return;
                if (drag) {
                  current.y = event.clientY;
                  const { others, held, to } = follow(drag);
                  settle(insertRows(others, held, to), id);
                } else {
                  press.current = undefined;
                  for (const animation of event.currentTarget.getAnimations()) animation.play();
                }
              }}
              onLostPointerCapture={event => {
                if (press.current?.pointer !== event.pointerId) return;
                for (const animation of event.currentTarget.getAnimations()) animation.play();
                settle();
              }}
              onKeyDown={event => {
                const link = isLink(event.target);
                if (!link || drag || !event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
                event.preventDefault();
                settle(stepRows(ids, id, other => other === id, event.key === "ArrowUp" ? -1 : 1), id, link);
              }}
            >
              {content}
            </section>
          );
        })}
      </div>
    </>
  );
}
