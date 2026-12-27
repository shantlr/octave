import { briefLines, briefSections, currentEvidence, type Brief, type BriefSection } from "./brief.ts";
import { maxMessageLength } from "./limits.ts";

export const sectionNames: Record<BriefSection, string> = { goal: "Goal", openQuestions: "Open questions", acceptanceChecks: "Acceptance checks", ruledOut: "Ruled out", parked: "Parked for later" };

const lists = briefSections.filter((key) => key !== "goal");
const names = Object.values(sectionNames).join("|");
/** A line of the goal that would otherwise start another section. */
const headingLike = new RegExp(String.raw`^(\\*##[ \t]+(?:${names})[ \t]*)$`, "gim");
const escapedHeading = new RegExp(String.raw`^\\(\\*##[ \t]+(?:${names})[ \t]*)$`, "gim");

/** The text of a brief as one Markdown document. The person edits it, and the agent has it as `brief/brief.md`. */
export function documentText(brief: Brief) {
  return [brief.goal.replace(headingLike, "\\$1"), ...lists.flatMap((key) => {
    const lines = briefLines(brief[key]);
    return lines.length ? [`## ${sectionNames[key]}\n${lines.map((line) => "- " + line).join("\n")}`] : [];
  })].filter(Boolean).join("\n\n");
}

/** Undefined when a section is too long. Headings that Octave does not know belong to the goal, wherever they are, so no text is lost. */
export function readDocument(brief: Brief, text: string): Brief | undefined {
  const parts: Record<BriefSection, string[]> = { goal: [], openQuestions: [], acceptanceChecks: [], ruledOut: [], parked: [] };
  let section: BriefSection = "goal";
  for (const line of text.replaceAll("\r\n", "\n").split("\n")) {
    const heading = /^##[ \t]+(.*\S)\s*$/.exec(line)?.[1]?.toLowerCase();
    const known = heading && briefSections.find((key) => sectionNames[key].toLowerCase() === heading);
    if (known) {
      section = known;
      if (known === "goal" && parts.goal.length) parts.goal.push("");
      continue;
    }
    if (heading && section !== "goal") {
      section = "goal";
      parts.goal.push("");
    }
    const lines = parts[section];
    const previous = lines.at(-1);
    // An item can go on in an indented line. Everything else is an item of its own.
    if (section !== "goal" && previous?.trim() && /^\s+(?![-*+]\s|\d+[.)]\s)\S/.test(line)) lines[lines.length - 1] = `${previous.trimEnd()} ${line.trim()}`;
    else lines.push(line);
  }
  const next = { ...brief };
  for (const key of briefSections) {
    next[key] = parts[key].join("\n").trim();
    if (key === "goal") next.goal = next.goal.replace(escapedHeading, "$1").replace(/\n{3,}/g, "\n\n");
    if (next[key].length > maxMessageLength) return undefined;
  }
  next.evidence = currentEvidence(next);
  return next;
}
