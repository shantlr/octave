import { isDone, outlineOf, workOf, type BriefOutline, type BriefType, type Implementation } from "@octave/contracts";
import type { WorkspaceData } from "../workspace-state.ts";
import { inPaneOrder } from "./lanes.ts";

export interface BriefProgress {
  id: string;
  type?: BriefType | undefined;
  requires: string[];
  sessionId?: string | undefined;
  title: string;
  /** An approval alone changes nothing. Only an implementation that is not dropped ends the draft. */
  state: "Draft" | "Implementing" | "Done";
}

type Source = Pick<WorkspaceData, "discussions" | "briefs" | "briefWork" | "implementations" | "details" | "outlines">;

const stateOf = (run: Implementation | undefined) => !run ? "Draft" : isDone(run) ? "Done" : "Implementing";

/** The work of each approval. The sidebar asks for many discussions at a time. */
const known = new WeakMap<readonly Implementation[], ReadonlyMap<string, Implementation[]>>();
function runsIn(implementations: readonly Implementation[]) {
  const runs = known.get(implementations) ?? Map.groupBy(implementations.filter(({ isDropped, scope }) => !isDropped && scope.type === "brief"), ({ scope }) => (scope.type === "brief" ? scope.revisionId : ""));
  known.set(implementations, runs);
  return runs;
}

/** The details have the latest words of the person, even before they are saved. `null`: nobody knows. */
function outlineIn({ discussions, briefs, briefWork, implementations, details, outlines }: Source, discussionId: string): BriefOutline | null | undefined {
  if (details && !details.includes(discussionId)) return outlines?.[discussionId];
  return outlineOf(briefs[discussionId], {
    title: discussions.find(({ id }) => id === discussionId)?.title ?? "",
    revisions: briefWork.revisions.filter((revision) => revision.discussionId === discussionId),
    launched: new Set(runsIn(implementations).keys()),
  });
}

/** Every brief of a discussion, in the order of the Brief pane. Undefined while nobody knows them, which is not the same as none. */
export function briefProgress(source: Source, discussionId: string): BriefProgress[] | undefined {
  const outline = outlineIn(source, discussionId);
  if (outline === null) return undefined;
  const runs = runsIn(source.implementations);
  const runOf = (revisionIds: string[]) => workOf(revisionIds.flatMap((id) => runs.get(id) ?? []));
  return inPaneOrder((outline?.outcomes ?? []).map((node) => ({ node, run: runOf(node.revisionIds) }))).map(({ node, run }) => ({
    id: node.id, type: node.type, requires: node.requires, sessionId: run?.discussionId, title: node.title, state: stateOf(run),
  }));
}

export const countBriefs = (briefs: readonly Pick<BriefProgress, "state">[]) => ({ done: briefs.filter(({ state }) => state === "Done").length, total: briefs.length });

export const describeCount = ({ done, total }: ReturnType<typeof countBriefs>) => `${done} of ${total} ${total === 1 ? "brief" : "briefs"} done`;

export const openBriefs = (source: Source | undefined, discussionId: string) =>
  (source && briefProgress(source, discussionId))?.filter(({ state }) => state === "Draft").map(({ title }) => title) ?? [];
