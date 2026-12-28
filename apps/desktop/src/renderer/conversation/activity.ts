import { useRuns } from "./selectors.ts";
import type { WorkspaceData } from "../workspace-state.ts";
import { isLive, type Run } from "@octave/contracts";
import { useMemo } from "react";
import { describeAgent } from "../agent-choice.tsx";

export function useDiscussionActivity(workspace: Pick<WorkspaceData, "catalog" | "steers">, id: string) {
  const runs = useRuns(id);
  const live = runs.find(({ status }) => isLive(status));
  const steers = useMemo(() => workspace.steers.filter(({ discussionId }) => discussionId === id), [workspace.steers, id]);
  const pending = steers.filter(({ status }) => status === "pending");
  const queued = steers.filter(({ status }) => status === "queued");
  const undelivered = steers.filter(({ status }) => status === "returned" || status === "uncertain");
  /** The next message waits behind these. */
  const hasEarlier = queued.length > 0 || undelivered.some(({ status }) => status === "uncertain");
  /** The reply is over, but the agent can still read a message and go on. */
  const isSettling = !live && pending.length > 0;
  const backendName = (run: Run | undefined) => (run ? describeAgent(workspace.catalog, { backendId: run.agent.backendId, modelId: null, thinkingId: null }) : "The agent");

  return { runs, live, steers, pending, queued, undelivered, hasEarlier, isSettling, backendName, workerName: backendName(live ?? runs.at(-1)) };
}

export type DiscussionActivity = ReturnType<typeof useDiscussionActivity>;
