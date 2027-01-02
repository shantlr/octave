import type { HistoryPage } from "@octave/contracts";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { keepClear } from "../passage-layout.ts";

/** Close enough to the start to fetch the next page before the reader gets there. */
const loadDistance = 600;

interface ThreadScrollOptions {
  discussionId: string;
  older: number | null;
  firstRunId: string | undefined;
  onHistory: (page: HistoryPage) => void;
}

/** The first complete block in view and its distance from the top. It stays right when text around it is added or wraps differently. */
export interface ReadingPlace {
  runId: string;
  index: number;
  top: number;
}

/** Where someone stopped reading, for the way back from another discussion. Discussions that were at their end are missing. */
const readingPlaces = new Map<string, ReadingPlace>();

const blocksOf = (article: Element) => [...article.querySelectorAll(".bubble, .markdown > *, .permission")];

export function findPlace(thread: Element): ReadingPlace | undefined {
  const edge = thread.getBoundingClientRect().top;
  let place: ReadingPlace | undefined;
  for (const article of thread.querySelectorAll<HTMLElement>("article")) {
    if (article.getBoundingClientRect().bottom < edge) continue;
    for (const [index, block] of blocksOf(article).entries()) {
      const top = block.getBoundingClientRect().top - edge;
      // A block that fills the whole view started above it.
      if (place && top >= thread.clientHeight) return place;
      place = { runId: article.dataset["run"]!, index, top };
      if (top >= 0) return place;
    }
  }
  return place;
}

export function returnTo(thread: Element, { runId, index, top }: ReadingPlace) {
  const article = [...thread.querySelectorAll<HTMLElement>("article")].find(({ dataset }) => dataset["run"] === runId);
  const block = article && blocksOf(article)[index];
  if (!block) return;
  const moved = block.getBoundingClientRect().top - thread.getBoundingClientRect().top - top;
  if (Math.abs(moved) >= 0.5) thread.scrollTop += moved;
}

export const sizeOf = ({ clientWidth, clientHeight }: Element) => `${clientWidth} ${clientHeight}`;

/**
 * Tells the style sheet how much text is hidden on each side, for the fades. A scroll timeline in CSS would be simpler,
 * but it is read before `settle` follows new text, and the last line would fade for a frame each time.
 */
function showHidden(thread: HTMLElement) {
  const { scrollHeight, scrollTop, clientHeight, style } = thread;
  const below = scrollHeight - scrollTop - clientHeight;
  style.setProperty("--hidden-above", `${scrollTop}px`);
  // The heights are rounded and the position is not, so the end can be a part of a pixel away.
  style.setProperty("--hidden-below", `${below < 1 ? 0 : below}px`);
}

/** Follows new text at the end, stays put for someone reading further up, and adds older messages above without moving the text. */
export function useThreadScroll({ discussionId, older, firstRunId, onHistory }: ThreadScrollOptions) {
  const ref = useRef<HTMLDivElement>(null);
  const isAtEnd = useRef(true);
  const isLoading = useRef(false);
  const place = useRef<ReadingPlace>(undefined);
  const lastTop = useRef(0);
  /** The height the reader has seen. Text that arrived since then is not part of it. */
  const seenHeight = useRef(0);
  /** The size of the pane that `settle` has dealt with. */
  const settledSize = useRef("");
  const losesFocus = useRef(false);
  /** While someone writes a comment or reads the details of a reply, the end is not followed. One can open before the other has closed. */
  const holders = useRef(new Set<string>());

  const measure = () => {
    const { scrollHeight, scrollTop, clientHeight } = ref.current!;
    // The browser moves the text itself when the pane changes its size, and says so before `settle` runs. Nobody has scrolled then.
    if (sizeOf(ref.current!) !== settledSize.current) return;
    const distance = Math.min(scrollHeight, seenHeight.current) - scrollTop - clientHeight;
    // Text can arrive between a scroll and its event. Only moving up means that someone wants to leave the end.
    isAtEnd.current = scrollTop < lastTop.current ? distance < 2 : isAtEnd.current || distance < 24;
    lastTop.current = scrollTop;
    place.current = findPlace(ref.current!);
    if (isAtEnd.current || !place.current) readingPlaces.delete(discussionId);
    else readingPlaces.set(discussionId, place.current);
  };

  // Stays the same function, so finished replies are not drawn again while text arrives.
  const hold = useCallback((value: boolean, holder = "note") => {
    const wasHeld = holders.current.size > 0;
    if (value) holders.current.add(holder);
    else holders.current.delete(holder);
    // Without a thread, the discussion is being left.
    if (value ? wasHeld : !wasHeld || holders.current.size > 0 || !ref.current) return;
    const { scrollHeight, scrollTop, clientHeight } = ref.current!;
    if (!value) {
      // Text may have arrived below in the meantime. Going there now would take the reader away.
      isAtEnd.current = scrollHeight - scrollTop - clientHeight < 24;
      // Also text from this very moment, which `settle` has not counted yet. `measure` would take the reader for someone at the end.
      seenHeight.current = scrollHeight;
    }
    measure();
  }, [discussionId]);

  /** False when there is nothing more to get. */
  const loadOlder = async () => {
    if (older === null) return false;
    if (isLoading.current) return true;
    isLoading.current = true;
    const result = await window.octave.getHistory(discussionId, older).catch(() => undefined);
    isLoading.current = false;
    if (!ref.current || result?.status !== "loaded") return false;
    measure();
    // The button disappears with the last page. Without a new place, the next Tab would start at the top of the window.
    losesFocus.current = result.page.older === null && document.activeElement?.matches(".earlier") === true;
    onHistory(result.page);
    return true;
  };

  const shownFirst = useRef(firstRunId);
  useLayoutEffect(() => {
    if (shownFirst.current !== undefined && shownFirst.current !== firstRunId && place.current) returnTo(ref.current!, place.current);
    shownFirst.current = firstRunId;
    seenHeight.current = ref.current!.scrollHeight;
    if (losesFocus.current) ref.current!.focus({ preventScroll: true });
    losesFocus.current = false;
  }, [firstRunId]);

  useLayoutEffect(() => {
    const thread = ref.current!;
    place.current = readingPlaces.get(discussionId);
    isAtEnd.current = place.current === undefined;
    // Runs before the next frame is drawn, for new text and for a pane that changes its size.
    const settle = () => {
      if (isAtEnd.current && holders.current.size === 0) thread.scrollTop = thread.scrollHeight;
      else if (place.current) returnTo(thread, place.current);
      lastTop.current = thread.scrollTop;
      seenHeight.current = thread.scrollHeight;
      settledSize.current = sizeOf(thread);
      showHidden(thread);
    };
    settle();
    const observer = new ResizeObserver(settle);
    observer.observe(thread);
    observer.observe(thread.firstElementChild!);
    return () => observer.disconnect();
  }, [discussionId]);

  const loadIfNear = () => {
    if (ref.current!.scrollTop < loadDistance) void loadOlder();
  };
  // Also when a page is too short to scroll at all.
  useEffect(loadIfNear, [older]);

  return {
    ref,
    older,
    loadOlder,
    hold,
    preservePosition: (summary: Element) => {
      // The native summary click changes the layout before the next resize observation.
      hold(true, "details");
      requestAnimationFrame(() => {
        if (!ref.current) return;
        if (!summary.matches("[open] > summary")) keepClear(ref.current, summary);
        // This height change was requested by the reader, so count it as seen.
        seenHeight.current = ref.current.scrollHeight;
        hold(false, "details");
      });
    },
    /** The same for a part that folds or unfolds over some time. `control` stays readable when the text around it goes away. */
    preserveDuring: (part: Element, control?: Element) => {
      hold(true, "fold");
      const follow = () => {
        const thread = ref.current;
        if (!thread) return;
        // Runs before the resize observer, which would otherwise hold on to the message below and move what is being read.
        if (control && part.hasAttribute("inert")) keepClear(thread, control);
        seenHeight.current = thread.scrollHeight;
        measure();
        if (part.getAnimations().length > 0) requestAnimationFrame(follow);
        else hold(false, "fold");
      };
      requestAnimationFrame(follow);
    },
    scrollTo: (top: number) => {
      ref.current!.scrollTop = top;
      measure();
    },
    onScroll: () => {
      showHidden(ref.current!);
      measure();
      loadIfNear();
    },
  };
}
