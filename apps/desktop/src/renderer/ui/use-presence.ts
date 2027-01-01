import { useLayoutEffect, useState, type RefObject } from "react";

// Keep the same children through a reversal. With reduced motion there is nothing to wait for.
export function usePresence(open: boolean, ref: RefObject<HTMLElement | null>) {
  const [present, setPresent] = useState(false);
  useLayoutEffect(() => {
    if (open) {
      setPresent(true);
      return;
    }
    if (!present) return;
    const animations = ref.current?.getAnimations?.() ?? [];
    if (!animations.length) {
      setPresent(false);
      return;
    }
    let current = true;
    void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
      if (current) setPresent(false);
    });
    return () => { current = false; };
  }, [open, present, ref]);
  return open || present;
}
