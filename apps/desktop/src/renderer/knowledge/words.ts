import type { KnowledgeEdit, KnowledgeItem, KnowledgePreview, KnowledgeUse, MemoryResults, Project } from "@octave/contracts";

type Projects = readonly Pick<Project, "id" | "name">[];

const projectName = (projects: Projects, id: string) => projects.find((project) => project.id === id)?.name ?? "its project";

/** Where it holds, and so also what a correction changes. */
export function scopeOf({ scope }: Pick<KnowledgeItem, "scope">, projects: Projects) {
  switch (scope.kind) {
    case "discussion":
      return { target: "this discussion", reach: "Changes it in this discussion only." };
    case "project":
      return { target: projectName(projects, scope.projectId), reach: `Changes it for every discussion of ${projectName(projects, scope.projectId)}.` };
    case "shared":
      return { target: "every project that shares it", reach: "Changes it for every project that shares it." };
    case "personal":
      return { target: "all projects", reach: "Changes it in all of your projects." };
  }
}

/** Only what is not clear from where it stands. */
export const newsOf: Partial<Record<KnowledgeUse, string>> = { changed: "Changed, sent again", ended: "The agent hears that it no longer holds" };

/** Where it holds, when that is more than this project. */
export const widerOf = ({ scope }: KnowledgeItem) => (scope.kind === "personal" ? "All projects" : scope.kind === "shared" ? "Shared with other projects" : undefined);

/** What of these the agent has already, and what goes out now. */
export function countUses(used: readonly { use: KnowledgeUse }[]) {
  const known = used.filter(({ use }) => use === "known").length;
  return known === used.length ? `${used.length} · already sent` : known === 0 ? String(used.length) : `${used.length} · ${used.length - known} to send`;
}

/** For a message that was sent already. */
export const pastUses: Record<KnowledgeUse, string> = { new: "Sent", changed: "Sent", known: "The agent had it", handoff: "Sent", ended: "Told that it no longer holds" };

const states: Partial<Record<KnowledgeItem["state"], string>> = { tentative: "Not settled", deferred: "Set aside for later", abandoned: "Dropped", superseded: "Replaced by a later decision", resolved: "Solved" };

export function whyNot({ item, reason }: KnowledgePreview["related"][number]) {
  if (reason === "no-room") return "Left out to keep it short";
  return states[item.state] ?? (item.kind === "proposal" ? "Only an idea so far" : "Not in force");
}

export const renewed = "The agent had read something that was taken back. Your next message starts it fresh, without that and without the replies after it.";

/** The year only when it is another one. */
export const dayOf = (at: number) => new Date(at).toLocaleDateString("en", { month: "short", day: "numeric", ...(new Date(at).getFullYear() !== new Date().getFullYear() && { year: "numeric" }) });

export const editProblems: Record<Extract<MemoryResults["memory.edit"], { status: "rejected" }>["reason"], string> = {
  stale: "It changed in the meantime. This is how it is now, so please look again.",
  denied: "This cannot be changed from here. You can still leave it out here.",
};

/** What was done, and how to take it back. An undo has none, because it is one already. */
export function receiptOf(edit: KnowledgeEdit, item: KnowledgeItem, projects: Projects): { text: string; undo?: KnowledgeEdit } {
  const { target } = scopeOf(item, projects);
  switch (edit.action) {
    case "exclude":
      return { text: "Left out of this discussion.", undo: { action: "include" } };
    case "include":
      return { text: "Used here again.", undo: { action: "exclude" } };
    case "correct":
      return { text: `Corrected for ${target}.`, undo: { action: "undo" } };
    default:
      return { text: `Undone for ${target}.` };
  }
}
