import type { TerminalTab } from "@octave/contracts/terminal";
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type RefObject } from "react";
import { nextLine, type LineTab } from "./line-tabs.ts";
import { tabGap } from "./tab-drag.ts";

const opening = { duration: 180, easing: "cubic-bezier(0.23, 1, 0.32, 1)" };
/** It starts gently, because the tabs after it are at rest. */
const closing = { duration: 220, easing: "cubic-bezier(0.4, 0, 0.2, 1)" };
/** After the last frame of a close, the next tab still has to come to rest under the pointer. In milliseconds. */
const settlingTime = closing.duration + 50;

/** The margin takes back the gap as well. */
const away = { width: "0px", marginLeft: `${-tabGap}px` };
const prefersStill = matchMedia("(prefers-reduced-motion: reduce)");

/** In pixels. From an automatic width, the size of the content would hold on until the end and then drop at once. */
function measure(element: Element) {
  const { width, marginLeft, opacity } = getComputedStyle(element);
  return { size: { width, marginLeft }, opacity };
}

function enter(element: Element) {
  for (const animation of element.getAnimations()) animation.cancel();
  if (prefersStill.matches) return;
  // From the right, where the plus is. From the left, it would seem to be put in before the others.
  element.animate([{ ...away, opacity: 0, translate: "14px" }, { ...measure(element).size, opacity: 1, translate: "0px" }], opening);
}

function leave(element: Element, onGone: () => void) {
  const { size, opacity } = measure(element);
  // Its last state stays until it is removed, or it would be back at its full width for a frame.
  element.animate([size, away], { ...closing, fill: "forwards" }).onfinish = onGone;
  // Gone before the gap is closed, so nobody sees its content being cut off.
  element.animate([{ opacity }, { opacity: 0 }], { duration: closing.duration * 0.6, easing: "ease-out", fill: "forwards" });
}

interface LineOptions {
  strip: RefObject<HTMLElement | null>;
  tabs: readonly TerminalTab[];
  shownId: string | undefined;
  /** A tab that came with the pane, and so without a motion of its own. */
  stillId: string | undefined;
}

/** Opens and closes the tabs of a line with a motion, and keeps the one in front in view meanwhile. */
export function useLineMotion({ strip, tabs, shownId, stillId }: LineOptions) {
  const [state, setState] = useState(() => ({ tabs, shownId, line: nextLine([], tabs, shownId) }));
  // While rendering, so a closed tab is never missing for a frame. Without motion, it is gone at once.
  if (state.tabs !== tabs || state.shownId !== shownId) setState({ tabs, shownId, line: nextLine(prefersStill.matches ? [] : state.line, tabs, shownId) });
  const { line } = state;

  const before = useRef<readonly LineTab[]>(undefined);
  const settledAt = useRef(0);
  const settling = useRef<ReturnType<typeof setTimeout>>(undefined);
  useLayoutEffect(() => {
    const last = before.current;
    before.current = line;
    // What is there when the line appears comes with it.
    if (!last) return;
    for (const { tab, isLeaving } of line) {
      const was = last.find((other) => other.tab.id === tab.id);
      if (was?.isLeaving === isLeaving) continue;
      const element = strip.current!.querySelector(`[data-id="${CSS.escape(tab.id)}"]`)!;
      if (isLeaving) leave(element, () => setState((now) => ({ ...now, line: now.line.filter((other) => !other.isLeaving || other.tab.id !== tab.id) })));
      else if (tab.id !== stillId) enter(element);
    }
    const isOpen = ({ tab: { id }, isLeaving }: LineTab) => !isLeaving && line.some((other) => !other.isLeaving && other.tab.id === id);
    if (last.every((entry) => entry.isLeaving || isOpen(entry))) return;
    settledAt.current = performance.now() + settlingTime;
    strip.current!.toggleAttribute("data-settling", true);
    clearTimeout(settling.current);
    settling.current = setTimeout(() => strip.current?.removeAttribute("data-settling"), settlingTime);
  }, [line, strip, stillId]);
  useEffect(() => () => clearTimeout(settling.current), []);

  // Only for another tab in front. After any other close, the line stays where it is scrolled to.
  useLayoutEffect(() => {
    let frame = 0;
    const keepInView = () => {
      const all = strip.current;
      const shown = all?.querySelector<HTMLElement>(".tab[data-shown]:not([data-leaving])");
      if (!all || !shown || all.hasAttribute("data-dragging")) return;
      const inset = parseFloat(getComputedStyle(all).paddingLeft);
      const { offsetLeft: left, offsetWidth: width } = shown;
      if (left + width + inset > all.scrollLeft + all.clientWidth) all.scrollLeft = left + width + inset - all.clientWidth;
      if (left - inset < all.scrollLeft) all.scrollLeft = left - inset;
      if (all.getAnimations({ subtree: true }).some(({ playState }) => playState === "running")) frame = requestAnimationFrame(keepInView);
    };
    keepInView();
    return () => cancelAnimationFrame(frame);
  }, [shownId, strip]);

  /** The second half of a double click on a close button. The keyboard has no count, and always means what it is on. */
  const isStrayClick = ({ detail }: MouseEvent) => detail > 0 && performance.now() < settledAt.current;
  return { line, isStrayClick };
}
