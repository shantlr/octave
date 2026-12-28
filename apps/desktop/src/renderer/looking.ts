import { useCallback, useEffect, useRef } from "react";

/** Between two automatic looks. A window that somebody only sees at the side needs fewer. */
const pauses = { focused: 2000, unfocused: 10_000 };
/** After a slow look, this many times as long as it took. */
const restFactor = 10;
/** Two events within this time are one return to the window. */
const together = 100;

/**
 * Looks at the disk again and again, but not while nobody can see it. `look` answers with what to do when its answer still counts.
 * A window that comes back into view or gets the focus looks at once.
 */
export function repeatLook(look: () => Promise<() => void>) {
  let isOver = false;
  let isLooking = false;
  let isWanted = false;
  let startedAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = { at: 0, took: 0 };

  const remaining = () => last.at + Math.max(document.hasFocus() ? pauses.focused : pauses.unfocused, restFactor * last.took) - performance.now();
  const wait = () => {
    clearTimeout(timer);
    // The window tells when it is back.
    if (!document.hidden) timer = setTimeout(onTimer, remaining());
  };
  // The focus can have gone since the timer was set, or the clock of the timer is a little ahead.
  const onTimer = () => (remaining() > 1 ? wait() : void check());
  const check = async () => {
    if (isLooking) {
      isWanted = true;
      return;
    }
    clearTimeout(timer);
    if (isOver || document.hidden) return;
    isLooking = true;
    startedAt = performance.now();
    const apply = await look();
    if (isOver) return;
    apply();
    const at = performance.now();
    last = { at, took: at - startedAt };
    isLooking = false;
    if (isWanted) {
      isWanted = false;
      void check();
    } else wait();
  };
  // Both can come together, and one look answers both. One that began before them can have missed something.
  const onReturn = () => {
    if (document.hidden) clearTimeout(timer);
    else if (!isLooking || performance.now() - startedAt > together) void check();
  };

  window.addEventListener("focus", onReturn);
  document.addEventListener("visibilitychange", onReturn);
  void check();
  return {
    /** For something that the person did, or that has just happened. */
    lookNow: () => void check(),
    stop: () => {
      isOver = true;
      clearTimeout(timer);
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    },
  };
}

/** Starts anew for another key, and does nothing without one. */
export function useRepeatedLook(key: string | null, look: () => Promise<() => void>) {
  const lookNow = useRef(() => {});
  const latest = useRef(look);
  latest.current = look;

  useEffect(() => {
    if (key === null) return;
    const looking = repeatLook(() => latest.current());
    lookNow.current = looking.lookNow;
    return () => {
      looking.stop();
      lookNow.current = () => {};
    };
  }, [key]);

  return useCallback(() => lookNow.current(), []);
}
