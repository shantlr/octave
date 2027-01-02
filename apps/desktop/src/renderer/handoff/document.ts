import { briefSections, parkInDocument, type Brief, type Plan } from "@octave/contracts";

export const lists = briefSections.filter((key) => key !== "goal");

/** The core answers with the new plan, which has a version of its own for each brief. */
export async function parkInPlan(id: string, brief: Brief & { plan: Plan }, briefId: string, question: string) {
  const outcomes = brief.plan.outcomes.map(item => item.id === briefId ? { ...item, document: parkInDocument(item.document, question) } : item);
  const result = await window.octave.saveBrief(id, { ...brief, plan: { ...brief.plan, outcomes } }).catch(() => undefined);
  return result?.status === "accepted";
}
