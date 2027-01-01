import { useRef, useState } from "react";

/** Follows what a click or a form has started, until it ends in any way. While it runs, `start` does nothing. */
export function useWork() {
  const [isRunning, setIsRunning] = useState(false);
  // The state arrives one drawing later, and a double click is faster.
  const running = useRef(false);
  const start = (begin: () => unknown) => {
    if (running.current) return;
    const work = begin();
    if (typeof (work as PromiseLike<unknown> | undefined)?.then !== "function") return;
    running.current = true;
    setIsRunning(true);
    // A failure stays with the one who started the work.
    void Promise.resolve(work).finally(() => {
      running.current = false;
      setIsRunning(false);
    });
  };
  return { isRunning, start };
}
