import { useCallback, useEffect, useRef } from "react";

/** After each look, at least this long, and ten times as long as the look took. */
const pause = 2000;

/**
 * Looks at the disk again and again, but not while nobody can see it. `look` answers with what to do when its answer still counts.
 * Starts anew for another key, and does nothing without one.
 */
export function useRepeatedLook(key: string | null, look: () => Promise<() => void>) {
  const lookNow = useRef(() => {});
  const latest = useRef(look);
  latest.current = look;

  useEffect(() => {
    if (key === null) return;
    let isCurrent = true;
    let isLooking = false;
    let isWanted = false;
    let timer: number | undefined;
    const check = async () => {
      if (isLooking) {
        isWanted = true;
        return;
      }
      clearTimeout(timer);
      isLooking = true;
      const at = performance.now();
      if (!document.hidden) {
        const apply = await latest.current();
        if (!isCurrent) return;
        apply();
      }
      isLooking = false;
      if (isWanted) {
        isWanted = false;
        void check();
      } else timer = window.setTimeout(check, Math.max(pause, 10 * (performance.now() - at)));
    };
    lookNow.current = () => void check();
    const onFocus = () => void check();
    window.addEventListener("focus", onFocus);
    void check();
    return () => {
      isCurrent = false;
      clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
      lookNow.current = () => {};
    };
  }, [key]);

  return useCallback(() => lookNow.current(), []);
}
