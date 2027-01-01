import { experimentOf } from "@octave/contracts";
import type { WorkspaceData, WorkspaceState } from "./workspace-state.ts";
import { describeStatus, isActiveImplementation } from "./implementation/words.ts";
import { briefProgress, hasDependencies, type BriefProgress } from "./brief/progress.ts";

// All visible copies and the close dialog share one calculation per status change.
function derive(state: WorkspaceState) {
  const { workspace, runs, requests, unread } = state;
  const implementations = workspace?.implementations ?? [];
  const parents = new Map(implementations.map(work => [work.discussionId, work.planningDiscussionId]));
  const active = new Set(implementations.filter(isActiveImplementation).map(work => work.discussionId));
  const experiments = new Set(implementations.filter(experimentOf).map(work => work.discussionId));
  const open = workspace?.discussions.filter(item => item.closedAt === null) ?? [];
  const statuses = new Map(open.map(({ id }) => [id, statusOf(id, state, implementations)]));
  const groups = Map.groupBy(implementations, work => work.planningDiscussionId);
  const summaries = new Map(Array.from(groups, ([id, work]) => [id, groupStatus(work, statuses, statuses.get(id ?? ""))]));
  // A dependency plan can be expanded before launch. Other drafts appear after the first implementation.
  const briefCounts = new Map<string, { merged: number; total: number }>();
  const briefTrees = new Map<string, BriefProgress[]>();
  const briefDrafts = new Map<string, BriefProgress[]>();
  for (const { id } of open) {
    const work = groups.get(id);
    if (!workspace || (!work && !hasDependencies(workspace, id))) continue;
    const briefs = briefProgress(workspace, id);
    if (briefs.some(brief => brief.requires?.length)) briefTrees.set(id, briefs);
    const drafts = briefs.filter(({ state }) => state === "Draft");
    if (!drafts.length) continue;
    briefDrafts.set(id, drafts);
    if (!work?.some(({ completion }) => completion?.status === "merged")) continue;
    briefCounts.set(id, { merged: briefs.filter(({ state }) => state === "Merged").length, total: briefs.length });
    if (summaries.get(id) === "Merged") summaries.set(id, "Unfinished");
  }
  // Later runs replace earlier ones. Only a session that shows as working names its agent.
  const agents = new Map(runs.filter(run => statuses.get(run.discussionId) === "Working").map(run => [run.discussionId, run.agent.backendId]));
  // A folded group stands for its brainstorm and all active work in it.
  const groupAgents = new Map(Array.from(groups, ([id, work]) => [id, sharedAgent([id, ...work.filter(isActiveImplementation).map(item => item.discussionId)], agents)]));
  const checks = new Map(runs.map(run => [run.discussionId, run.checks?.find(item => !item.ended)]));
  return { workspace, runs, requests, unread, parents, experiments, active, statuses, summaries, agents, groupAgents, briefCounts, briefTrees, briefDrafts, checks, busy: busySessions(state) };
}

let cached: ReturnType<typeof derive> | undefined;
export function sessionStatus(state: WorkspaceState) {
  if (!cached || cached.workspace !== state.workspace || cached.runs !== state.runs ||
      cached.requests !== state.requests || cached.unread !== state.unread) cached = derive(state);
  return cached;
}

function busySessions({ workspace, runs }: WorkspaceState) {
  const busy = new Set<string>();
  for (const run of runs) {
    if (run.status === "streaming" || run.status === "stopping") busy.add(run.discussionId);
  }
  for (const work of workspace?.implementations ?? []) {
    if (["preparing", "setting-up", "starting"].includes(work.status) || work.completion?.status === "merging") busy.add(work.discussionId);
  }
  for (const draft of workspace?.briefWork.drafts ?? []) {
    if (draft.status === "running" || draft.status === "stopping") busy.add(draft.discussionId);
  }
  for (const id of workspace?.drafting ?? []) busy.add(id);
  return busy;
}

function statusOf(discussionId: string, { runs, requests, unread }: WorkspaceState, implementations: WorkspaceData["implementations"]) {
  if (requests.some((request) => request.discussionId === discussionId && request.status === "pending")) return "Question";
  const implementation = implementations.find((candidate) => candidate.discussionId === discussionId);
  const preparation = implementation && describeStatus(implementation);
  if (preparation) return preparation;
  const latest = runs.findLast((run) => run.discussionId === discussionId);
  if (latest?.outage?.state === "unattached") return "Unreachable";
  if (latest?.outage && latest.outage.state !== "slow" && latest.status !== "stopping") return "Offline";
  if (latest?.status === "streaming" || latest?.status === "stopping") return "Working";
  if (latest?.status === "failed") return "Failed";
  if (unread.has(discussionId)) return "New";
  return latest?.status === "interrupted" ? "Interrupted" : implementation ? "Open" : "";
}

/** A reply is on its way, also while it waits for the connection. */
export function isReplying(status: string | undefined) {
  return status === "Working" || status === "Offline" || status === "Unreachable";
}

/** Undefined when different agents are working, because one logo would hide the others. */
function sharedAgent(ids: (string | null)[], agents: ReadonlyMap<string | null, string>) {
  const working = new Set(ids.map(id => agents.get(id)).filter(agent => agent !== undefined));
  return working.size === 1 ? [...working][0] : undefined;
}

function groupStatus(work: WorkspaceData["implementations"], statuses: ReadonlyMap<string, string>, own: string | undefined) {
  const active = work.filter(isActiveImplementation);
  // The discussion can go on after its work has ended, or beside work that rests.
  const reply = isReplying(own) ? own : undefined;
  if (!active.length) return reply ?? (work.some((item) => item.completion?.status === "merged") ? "Merged" : "Dropped");

  const labels = active.map(({ discussionId }) => statuses.get(discussionId));
  if (labels.includes("Question")) return "Question";
  if (labels.includes("New")) return "New";
  if (labels.includes("Unreachable")) return "Unreachable";
  if (labels.includes("Offline")) return "Offline";
  return active.map(describeStatus).find(Boolean) || (labels.includes("Working") ? "Working" : reply ?? "Open");
}
