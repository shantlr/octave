import type { KnowledgeEdit, KnowledgeItem, KnowledgePreview, KnowledgeUse, MemoryResults, Project } from "@octave/contracts";

type Projects = readonly Pick<Project, "id" | "name">[];

const projectName = (projects: Projects, id: string) => projects.find((project) => project.id === id)?.name ?? "its project";

/** Where it holds, and so also what a correction changes. */
export function scopeOf({ scope }: Pick<KnowledgeItem, "scope">, projects: Projects) {
  switch (scope.kind) {
    case "discussion":
      return { label: "This discussion", target: "this discussion", reach: "Changes it in this discussion only." };
    case "project":
      return { label: projectName(projects, scope.projectId), target: projectName(projects, scope.projectId), reach: `Changes it for every discussion of ${projectName(projects, scope.projectId)}.` };
    case "shared":
      return { label: "Shared", target: "every project that shares it", reach: "Changes it for every project that shares it." };
    case "personal":
      return { label: "All projects", target: "all projects", reach: "Changes it in all of your projects." };
  }
}

const kinds: Record<KnowledgeItem["kind"], string> = { decision: "Decision", preference: "Preference", problem: "Open problem", proposal: "Proposal", observation: "Background" };

export const kindOf = ({ kind, state, isEvidence }: KnowledgeItem) => (isEvidence ? "On record" : state === "resolved" ? "Problem" : kinds[kind]);

export const uses: Record<KnowledgeUse, string> = {
  new: "Goes with your message",
  changed: "Changed, goes with your message",
  known: "The agent has it",
  handoff: "Goes with the decisions of this discussion",
  ended: "The agent hears that it no longer holds",
};

/** For a message that was sent already. */
export const pastUses: Record<KnowledgeUse, string> = { new: "Sent", changed: "Sent", known: "The agent had it", handoff: "Sent", ended: "Told that it no longer holds" };

const states: Partial<Record<KnowledgeItem["state"], string>> = { tentative: "Not settled", deferred: "Set aside for later", abandoned: "Dropped", superseded: "Replaced", resolved: "Solved" };

export function whyNot({ item, reason }: KnowledgePreview["related"][number]) {
  if (reason === "unrelated") return "Not related to your message";
  if (reason === "no-room") return "Left out to keep it short";
  return states[item.state] ?? (item.kind === "proposal" ? "Only proposed" : "Not in force");
}

export function describeSession(session: KnowledgePreview["session"], used: KnowledgePreview["used"]) {
  if (session === "renewed") return "The agent had read something that was taken back. Your next message starts it fresh, without that and without the replies after it.";
  if (used.length === 0) return "Nothing here applies to your next message yet.";
  if (session === "new") return "A new agent session gets this in front of your message.";
  return used.every(({ use }) => use === "known") ? "The agent already has all of this, so nothing is added." : "The agent gets only what is new or changed.";
}

export const editProblems: Record<Extract<MemoryResults["memory.edit"], { status: "rejected" }>["reason"], string> = {
  stale: "It changed in the meantime. This is how it is now, so please look again.",
  denied: "This cannot be changed from here. You can still exclude it here.",
};

/** What was done, and how to take it back. An undo has none, because it is one already. */
export function receiptOf(edit: KnowledgeEdit, item: KnowledgeItem, projects: Projects): { text: string; undo?: KnowledgeEdit } {
  const { target } = scopeOf(item, projects);
  switch (edit.action) {
    case "exclude":
      return { text: "Excluded in this discussion.", undo: { action: "include" } };
    case "include":
      return { text: "Used in this discussion again.", undo: { action: "exclude" } };
    case "correct":
      return { text: `Corrected for ${target}.`, undo: { action: "undo" } };
    default:
      return { text: `Undone for ${target}.` };
  }
}
