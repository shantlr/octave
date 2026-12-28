import { briefLines, briefSections, currentEvidence, type Brief } from "@octave/contracts";

export const lists = briefSections.filter((key) => key !== "goal");

export async function parkQuestion(id: string, brief: Brief, question: string) {
  const next = {
    ...brief,
    openQuestions: briefLines(brief.openQuestions).filter(q => q !== question).join("\n"),
    parked: [...briefLines(brief.parked), question].join("\n"),
  };
  next.evidence = currentEvidence(next);
  const result = await window.octave.saveBrief(id, next).catch(() => undefined);
  return result?.status === "accepted" ? next : undefined;
}
