import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent, type WheelEvent } from "react";
import { findPlace, returnTo, sizeOf, type ReadingPlace } from "../conversation/use-thread-scroll.ts";

/** How close to the top someone scrolls before the next batch is fetched. */
const loadDistance = 200;
const upKeys = ["ArrowUp", "PageUp", "Home"];

/** Starts at the end, and keeps the message that is being read in place while older ones, pictures or another width change what is around it. */
export function useTranscriptScroll({ canLoad, load }: { canLoad: boolean; load: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const isAtEnd = useRef(true);
  const place = useRef<ReadingPlace>(undefined);
  const lastTop = useRef(0);
  const settledSize = useRef("");

  const settle = () => {
    const transcript = ref.current!;
    if (isAtEnd.current) transcript.scrollTop = transcript.scrollHeight;
    else if (place.current) returnTo(transcript, place.current);
    lastTop.current = transcript.scrollTop;
    settledSize.current = sizeOf(transcript);
  };
  // Before the browser draws what a render has changed.
  useLayoutEffect(settle);
  useEffect(() => {
    const observer = new ResizeObserver(settle);
    observer.observe(ref.current!);
    observer.observe(ref.current!.firstElementChild!);
    return () => observer.disconnect();
  }, []);

  const loadOlder = () => {
    isAtEnd.current = false;
    place.current = findPlace(ref.current!);
    load();
  };
  /** A short transcript cannot scroll, and at the top there is nothing left to scroll. */
  const loadFromTop = () => {
    if (canLoad && ref.current!.scrollTop <= 0) loadOlder();
  };

  return {
    loadOlder,
    region: {
      ref,
      onScroll: () => {
        const transcript = ref.current!;
        // The browser moved the text itself for another size. Nobody has scrolled.
        if (sizeOf(transcript) !== settledSize.current) return;
        const { scrollTop, scrollHeight, clientHeight } = transcript;
        const isUp = scrollTop < lastTop.current;
        lastTop.current = scrollTop;
        isAtEnd.current = scrollHeight - scrollTop - clientHeight < 2;
        place.current = findPlace(transcript);
        if (canLoad && isUp && scrollTop < loadDistance) loadOlder();
      },
      onWheel: ({ deltaY }: WheelEvent) => {
        if (deltaY < 0) loadFromTop();
      },
      onKeyDown: ({ key }: KeyboardEvent) => {
        if (upKeys.includes(key)) loadFromTop();
      },
      onClick: ({ target }: MouseEvent) => {
        // What unfolds grows downwards from where it was clicked.
        if (!(target as Element).closest("summary")) return;
        isAtEnd.current = false;
        place.current = undefined;
      },
    },
  };
}
