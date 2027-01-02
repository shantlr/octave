import { isDeepStrictEqual } from "node:util";
import { branchNameOf, branchRule, designFlows, emptyBrief, isFree, isOfOutcome, mainRef, nextVersion, outcomeId, parsePlan, planRows, readDocument, splittingRule, type FeatureBranch, type Plan } from "@octave/contracts";
import type { AgentTool } from "../agent.ts";
import type { Store } from "../store.ts";

export function planningContext(store: Store, id: string, notCarriedOver?: ReturnType<typeof leftBehind>) {
  const saved = store.briefs.find(id);
  const runs = store.implementations.snapshot();
  const revisions = store.briefs.revisions(id);
  const history = revisions.map(r => ({
    outcome: outcomeId(r) ?? saved?.plan?.outcomes.find(node => isOfOutcome(saved.plan!, node.id, r))?.id ?? "ready-" + r.number, title: r.title, revision: r.number,
    implementations: runs.filter(i => i.scope.type === "brief" && i.scope.revisionId === r.id).map(i => ({
      status: i.isDropped ? "dropped" : i.completion?.status ?? i.status, target: i.targetRef, agent: i.agent.backendId,
    })),
  }));
  const designs = store.designs.of(id);
  // A screen that only pictures the flow is nothing to build.
  const { proposals } = designFlows(designs, id);
  const mockups = designs.revisions.filter(d => proposals.some(screen => screen.options.includes(d))).map(d => ({
    id: d.directionId, title: d.title, approved: designs.approvals.some(a => a.revisionId === d.id && !a.ended),
  }));
  return JSON.stringify({
    version: saved?.agentVersion ?? 0,
    plan: saved?.plan ? { branch: saved.plan.branch, outcomes: saved.plan.outcomes } : null,
    branchState: saved?.plan && describeBranch(saved.plan, store.features.find(id)),
    inBriefFile: saved?.plan?.current ?? null,
    history, mockups, notCarriedOver,
  });
}

function describeBranch(plan: Plan, feature: FeatureBranch | undefined) {
  const { branch, destination } = plan;
  if (feature?.merge?.status === "merged") return `${branch} was merged into main. Later Handoffs start from main and merge into main. Keep this branch name in the plan.`;
  if (feature) return `${branch} exists and is shared by all briefs. Its name is fixed.`;
  if (isFree(plan, feature)) return "No branch is planned. The person chooses at each Handoff where it starts and merges.";
  if (branch === branchNameOf(mainRef)) return "Every brief starts from main and merges into main.";
  return destination ? `The person saved ${branch}. The first Handoff ${destination.kind === "new" ? "creates it from main" : "uses this existing branch"}.` : `${branch} is your suggestion. The person confirms or edits it before the first Handoff.`;
}

/** What a merge can lose without anyone noticing. A question can also be settled and a mockup given up, so this only points at them. */
function leftBehind(before: Plan | undefined, { outcomes }: Plan) {
  const removed = before?.outcomes.filter(old => !outcomes.some(node => node.id === old.id)) ?? [];
  const questions = removed.flatMap(node => readDocument(emptyBrief, node.document)?.openQuestions.split("\n") ?? []).map(line => line.replace(/^\s*[-*]\s+/, "").trim());
  const openQuestions = questions.filter(question => question && !outcomes.some(node => node.document.includes(question)));
  const mockups = [...new Set(removed.flatMap(node => node.mockups))].filter(link => !outcomes.some(node => node.mockups.includes(link)));
  return openQuestions.length || mockups.length ? { openQuestions, mockups } : undefined;
}

/** The client supplies draft contents. Only core can associate them with launched work. Returns why the plan cannot be saved, for the agent. */
export function preparePlan(store: Store, id: string, plan: Plan, byPerson = false): string | null {
  const saved = store.briefs.find(id) ?? emptyBrief;
  const old = saved.plan;
  const feature = store.features.find(id);
  if (feature && feature.ref !== "refs/heads/" + plan.branch) return `The shared branch ${branchNameOf(feature.ref)} is in use since the first Handoff, so the branch has to stay ${branchNameOf(feature.ref)}.`;
  // Only the person settles the branch. What the agent sends is a suggestion, which leaves a saved choice for the same branch alone.
  if (!byPerson || feature) {
    delete plan.destination;
    if (old?.destination && old.branch === plan.branch) plan.destination = old.destination;
  }
  const directions = new Set(store.designs.directions(id).map(d => d.id));
  for (const node of plan.outcomes) {
    const unknown = node.mockups.filter(link => !directions.has(link));
    if (unknown.length) return `Brief "${node.title}" links mockups that this discussion does not have: ${unknown.join(", ")}. Use the IDs under mockups.`;
    if (!readDocument(emptyBrief, node.document)) return `The document of brief "${node.title}" has a section that is too long. Shorten it.`;
  }
  const history: NonNullable<Plan["history"]> = Object.create(null);
  const version = nextVersion(saved);
  const changed = new Set<string>();
  const { title } = store.findDiscussion(id)!;
  const isMerge = old?.outcomes.some((item) => !plan.outcomes.some((node) => node.id === item.id)) === true;
  for (const node of plan.outcomes) {
    const previous = old?.outcomes.find(item => item.id === node.id);
    const { followsTitle, followsGoal, ...record } = old?.history?.[node.id] ?? { version: saved.agentVersion };
    if (old?.branch !== plan.branch || !isDeepStrictEqual(previous, node)) changed.add(node.id);
    history[node.id] = {
      ...record,
      ...(changed.has(node.id) && { version, ...(isMerge && { mergedVersion: version }) }),
      ...(previous && previous.document !== node.document && { before: previous.document }),
      ...((previous ? followsTitle && previous.title === node.title : byPerson && node.title === title) && { followsTitle: true as const }),
      ...(followsGoal && previous?.title === node.title && { followsGoal: true as const }),
    };
  }
  // Whatever was not launched can go. Its approval goes with it, because a launch needs the brief in the plan at the approved version.
  for (const { node, run } of old ? planRows(old, id, store.briefs.revisions(id), store.implementations.outlines()) : []) {
    if (!run) continue;
    const launched = `Brief "${node.title}" (${node.id}) is already launched`;
    if (!history[node.id]) return `${launched} and cannot be removed. Include it unchanged. Only briefs that were not launched can be merged.`;
    const isElsewhere = !run.scope.experiment && run.targetRef !== "refs/heads/" + plan.branch;
    if (old!.branch !== plan.branch && isElsewhere) return `${launched}, so the branch has to stay ${old!.branch}.`;
    if (isElsewhere && isFree(old!, feature) && plan.outcomes.some(({ requires }) => requires.includes(node.id))) return `${launched} for ${run.targetRef ?? "no branch"}, so a brief that requires it needs that branch for the whole plan.`;
    if (!isDeepStrictEqual(old!.outcomes.find(item => item.id === node.id), plan.outcomes.find(item => item.id === node.id))) return `${launched} and cannot be changed. Include it unchanged, and put new work into another brief.`;
  }
  if (old?.current !== undefined) plan.current = old.current;
  plan.history = history;
  return null;
}

export function planningTool(store: Store, id: string, save: (plan: Plan, version: number) => string | null, available: () => boolean): AgentTool {
  return {
    name: "coordinate_briefs", title: "Coordinate briefs",
    description: "Read with no arguments. Every brief of the discussion is in the plan, also a single one. A null plan means no draft exists yet. Create the first draft yourself in brief/brief.md, or submit version and plan here to create it. inBriefFile names the brief whose text is in brief/brief.md now. Edit that text in the file, and keep its ID here. Without one, every brief was handed off, and new words in that file become a new brief. " + splittingRule + " Replace the whole plan with stable IDs and current version. To merge briefs that were not launched, submit the plan once with one brief in their place and leave the others out. Carry over their content, open questions and mockup links. If the result has notCarriedOver, it lists open questions and mockups of removed briefs that no brief has now. Add them in another update unless the person settled or dropped them. A brief is launched when history lists an implementation for it that is not dropped. For a launched brief use its exact outcome ID from history and keep the original destination. Update dependencies and affected drafts whenever they change. Use brief.md headings for each document. Link Studio direction IDs under mockups. Preserve user links. Leave launched outcomes unchanged. " + branchRule + " Never starts work.",
    inputSchema: { type: "object", properties: { version: { type: "integer" }, plan: { type: "object", properties: { branch: { type: "string" }, outcomes: { type: "array", items: { type: "object", properties: { type: { type: "string", enum: ["implementation", "experiment"] }, id: { type: "string" }, title: { type: "string" }, document: { type: "string" }, requires: { type: "array", items: { type: "string" } }, mockups: { type: "array", items: { type: "string" } } }, required: ["id","title","document","requires","mockups"], additionalProperties: false } } }, required: ["branch","outcomes"], additionalProperties: false } }, additionalProperties: false },
    onOffered() {},
    call(input) {
      try {
        if (!available()) throw Error("Turn ended");
        const { plan, version } = input as { plan?: unknown; version: number };
        if (!plan) return { text: planningContext(store, id), isError: false };
        const before = store.briefs.find(id)?.plan;
        const next = parsePlan(plan);
        const problem = save(next, version);
        if (problem !== null) throw Error(problem);
        return { text: planningContext(store, id, leftBehind(before, next)), isError: false };
      } catch (error) {
        return { text: String(error), isError: true };
      }
    },
  };
}
