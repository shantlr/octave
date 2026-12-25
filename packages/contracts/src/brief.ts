import type { DecisionRecord, Discussion, Project } from "./index.ts";

/** The parts of a handoff that the user writes. Decisions join by their own status, except the excluded ones. */
export interface Brief {
  goal: string;
  openQuestions: string;
  acceptanceChecks: string;
  excludedDecisionIds: string[];
}

export const emptyBrief: Brief = { goal: "", openQuestions: "", acceptanceChecks: "", excludedDecisionIds: [] };

export interface BriefSource {
  discussion: Discussion;
  projects: Project[];
  decisions: DecisionRecord[];
  brief: Brief;
}

/** The whole export. It takes no messages, drafts or diagnostics, so none of them can end up in a brief. */
export function renderBrief({ discussion, projects, decisions, brief }: BriefSource) {
  const name = (projectId: string) => projects.find(({ id }) => id === projectId)?.name ?? "";
  const linked = discussion.linkedProjectIds.map(name);
  const chosen = decisions.filter(({ id, discussionId, status }) => discussionId === discussion.id && status === "active" && !brief.excludedDecisionIds.includes(id));

  const sections = [
    ["Goal", brief.goal.trim()],
    ["Decisions", chosen.map(({ text, rationale }) => [`- ${indent(text)}`, ...(rationale.trim() ? [`  - Why: ${indent(rationale, 4)}`] : [])].join("\n")).join("\n")],
    ["Open questions", list(brief.openQuestions, "- ")],
    ["Acceptance checks", list(brief.acceptanceChecks, "- [ ] ")],
  ] as const;

  return [
    `# ${discussion.title}`,
    `Project: ${name(discussion.homeProjectId)}${linked.length > 0 ? `. Also concerns: ${linked.join(", ")}` : ""}`,
    ...sections.filter(([, text]) => text !== "").map(([title, text]) => `## ${title}\n\n${text}`),
  ].join("\n\n") + "\n";
}

export function briefFileName(title: string) {
  const slug = title.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 60).replace(/-$/, "");
  return `${slug || "discussion"}-brief.md`;
}

/** One line is one item. Markers that were typed anyway are not doubled. */
function list(text: string, marker: string) {
  return text
    .split("\n")
    .map((line) => line.trim().replace(/^([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/, ""))
    .filter(Boolean)
    .map((line) => marker + line)
    .join("\n");
}

function indent(text: string, by = 2) {
  return text.trim().replaceAll("\n", `\n${" ".repeat(by)}`);
}
