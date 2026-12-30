import type { InventoryResult, Run } from "@octave/contracts";
import { useEffect, useState } from "react";
import { useWorkspaceStore } from "../workspace.ts";

type Answer = InventoryResult | { status: "failed" };

/** What this agent has in this discussion. Undefined while the first answer is on its way, never that of another agent or discussion. */
export function useInventory(discussionId: string, backendId: string, lastRun: Run | undefined): Answer | undefined {
  const version = useWorkspaceStore((state) => state.inventoryVersion);
  const [loaded, setLoaded] = useState<{ discussionId: string; backendId: string; answer: Answer }>();
  useEffect(() => {
    let isCurrent = true;
    const show = (answer: Answer) => isCurrent && setLoaded({ discussionId, backendId, answer });
    void window.octave.getInventory(discussionId, backendId).then(show, () => show({ status: "failed" }));
    return () => {
      isCurrent = false;
    };
    // The start and the end of a run decide whether there is a session.
  }, [discussionId, backendId, version, lastRun?.id, lastRun?.status]);
  return loaded?.discussionId === discussionId && loaded.backendId === backendId ? loaded.answer : undefined;
}
