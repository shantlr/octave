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

/** Every line with the section that it belongs to. A heading that Octave does not know is a line of the goal. */
function linesOf(text: string) {
  let section: BriefSection = "goal";
  let previous = "";
  return text.replaceAll("\r\n", "\n").split("\n").map((line) => {
    const heading = /^##[ \t]+(.*\S)\s*$/.exec(line)?.[1]?.toLowerCase();
    const known = heading && briefSections.find((key) => sectionNames[key].toLowerCase() === heading);
    // An item can go on in an indented line. Everything else is an item of its own.
    const isContinued = !heading && section !== "goal" && previous.trim() !== "" && /^\s+(?![-*+]\s|\d+[.)]\s)\S/.test(line);
    if (heading) section = known || "goal";
    previous = known ? "" : line;
    return { line, section, isHeading: !!known, isContinued };
  });
}

/** Undefined when a section is too long. Headings that Octave does not know belong to the goal, wherever they are, so no text is lost. */
export function readDocument(brief: Brief, text: string): Brief | undefined {
  const parts: Record<BriefSection, string[]> = { goal: [], openQuestions: [], acceptanceChecks: [], ruledOut: [], parked: [] };
  let last: BriefSection = "goal";
  for (const { line, section, isHeading, isContinued } of linesOf(text)) {
    const lines = parts[section];
    if (section === "goal" && (isHeading ? lines.length > 0 : last !== "goal")) lines.push("");
    if (isContinued) lines[lines.length - 1] = `${lines.at(-1)!.trimEnd()} ${line.trim()}`;
    else if (!isHeading) lines.push(line);
    last = section;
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

/** Moves a question to the parked ones. All other lines stay exactly as they were written, so only the question shows up as a change. */
export function parkInDocument(text: string, question: string) {
  const items: { text: string; section: BriefSection; isHeading: boolean }[] = [];
  for (const { line, section, isHeading, isContinued } of linesOf(text)) {
    if (isContinued) items.at(-1)!.text += `\n${line}`;
    else items.push({ text: line, section, isHeading });
  }
  const wordsOf = (item: string) => briefLines(item.split("\n").map((line) => line.trim()).join(" "))[0];
  let left = items.filter((item) => item.section !== "openQuestions" || item.isHeading || wordsOf(item.text) !== question);
  const hasQuestions = left.some((item) => item.section === "openQuestions" && !item.isHeading && item.text.trim());
  if (!hasQuestions) left = left.filter(({ section }) => section !== "openQuestions");
  const end = left.findLastIndex((item) => item.section === "parked" && item.text.trim());
  const lines = left.map((item) => item.text);
  if (end !== -1) return lines.toSpliced(end + 1, 0, `- ${question}`).join("\n");
  return [lines.join("\n").trimEnd(), `## ${sectionNames.parked}\n- ${question}`].filter(Boolean).join("\n\n");
}
