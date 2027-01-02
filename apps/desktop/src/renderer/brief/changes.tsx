import type { BriefResults, BriefUpdate } from "@octave/contracts";
import { useEffect, useState } from "react";
import { formatAge } from "../quota-text.ts";

/** The text before and after one change. Undefined until it is there. */
export function useChanges(update: BriefUpdate | undefined) {
  const [loaded, setLoaded] = useState<{ id: string; result: BriefResults["brief.changes"] | { status: "failed" } }>();
  const updateId = update?.id;
  useEffect(() => {
    if (updateId === undefined) return;
    let isCurrent = true;
    window.octave.briefs.changes(updateId).catch(() => ({ status: "failed" as const })).then((result) => isCurrent && setLoaded({ id: updateId, result }));
    return () => {
      isCurrent = false;
    };
    // The same change grows while its agent works.
  }, [updateId, update?.updatedAt]);
  return loaded?.id === updateId ? loaded?.result : undefined;
}

export function Age({ time }: { time: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [time]);
  return formatAge(Date.parse(time), Math.max(now, Date.parse(time)));
}
