import type { UpdateComparison, UpdateState } from "@octave/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

export interface UpdatesControl {
  state: UpdateState;
  /** Missing until Git has answered. */
  comparison: UpdateComparison | undefined;
  isChecking: boolean;
  /** The last check failed, so `comparison` is from one before it. */
  hasCheckFailed: boolean;
  look: () => void;
  start: () => void;
}

/** Undefined in an app that cannot build itself again. */
export function useUpdates(canUpdate: boolean): UpdatesControl | undefined {
  const [state, setState] = useState<UpdateState>({ status: "idle" });
  const [comparison, setComparison] = useState<UpdateComparison>();
  const [isChecking, setIsChecking] = useState(false);
  const [hasCheckFailed, setHasCheckFailed] = useState(false);
  /** Opening the page and coming back can both ask. Only the latest answer counts. */
  const latest = useRef(0);

  const look = useCallback(() => {
    const request = ++latest.current;
    const finish = (hasFailed: boolean) => {
      setIsChecking(false);
      setHasCheckFailed(hasFailed);
    };
    setIsChecking(true);
    void window.octave.updates.look().then((overview) => {
      if (request !== latest.current) return;
      finish(!overview);
      if (!overview) return;
      // Looking again is not news. Only a new outcome may show its notice again.
      setState((current) => (JSON.stringify(current) === JSON.stringify(overview.state) ? current : overview.state));
      setComparison(overview.comparison);
    }, () => {
      if (request === latest.current) finish(true);
    });
  }, []);

  useEffect(() => {
    if (!canUpdate) return;
    const stop = window.octave.updates.onChange((next) => {
      setState(next);
      if (next.status !== "running") look();
    });
    look();
    // Commits are made elsewhere, so they are new when the person comes back.
    window.addEventListener("focus", look);
    return () => {
      stop();
      window.removeEventListener("focus", look);
    };
  }, [canUpdate, look]);

  const start = useCallback(() => {
    void window.octave.updates.start().catch(() => setState({ status: "failed", message: "The rebuild could not start.", hasLog: false }));
  }, []);

  return canUpdate ? { state, comparison, isChecking, hasCheckFailed, look, start } : undefined;
}
