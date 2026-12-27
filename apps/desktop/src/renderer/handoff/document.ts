import { briefLines, briefSections, currentEvidence, maxMessageLength, type Brief, type BriefSection } from "@octave/contracts";

export const sectionNames: Record<BriefSection, string> = { goal: "Goal", openQuestions: "Open questions", acceptanceChecks: "Acceptance checks", ruledOut: "Ruled out", parked: "Parked for later" };

export const lists = briefSections.filter((key) => key !== "goal");

export function documentText(brief: Brief) {
  // Escape heading-like lines in a freeform goal so that editing a list cannot reclassify them.
  const goal = brief.goal.replace(/^(\\*## )/gm, "\\$1");
  return [goal, ...lists.flatMap((key) => {
    const lines = briefLines(brief[key]);
    return lines.length ? [`## ${sectionNames[key]}\n${lines.map((line) => "- " + line).join("\n")}`] : [];
  })].join("\n\n");
}

export function readDocument(brief: Brief, text: string) {
  const next = { ...brief };
  for (const key of briefSections) next[key] = "";
  let section: BriefSection = "goal";
  for (const line of text.split("\n")) {
    const heading = lists.find((key) => line.trimEnd() === "## " + sectionNames[key]);
    if (heading) section = heading;
    else next[section] += line + "\n";
  }
  for (const key of briefSections) {
    next[key] = key === "goal" ? next[key].replace(/^\\(\\*## )/gm, "$1").trim() : next[key].trim();
    if (next[key].length > maxMessageLength) return;
  }
  next.evidence = currentEvidence(next);
  return next;
}
