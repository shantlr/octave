import { briefLines, emptyBrief, planRows, readDocument, type Brief, type BriefRevision, type Implementation } from "@octave/contracts";
import { inPaneOrder } from "../brief/lanes.ts";

/** What one brief of a discussion still asks. */
export interface QuestionGroup {
  /** The brief in the plan. Undefined for the one brief of a discussion that was never split. */
  briefId: string | undefined;
  title: string;
  questions: string[];
  parked: string[];
  /** Its implementation has started, so the core refuses every change of it. */
  isLocked: boolean;
}

interface Source {
  discussionId: string;
  brief: Brief | undefined;
  revisions: BriefRevision[];
  implementations: Implementation[];
}

/** By brief, in the order of the Briefs pane. A split brief keeps its old text beside the plan, which nobody updates any more, so only the plan counts then. */
export function questionGroups({ discussionId, brief, revisions, implementations }: Source): QuestionGroup[] {
  const read = ({ openQuestions, parked }: Brief) => ({ questions: [...new Set(briefLines(openQuestions))], parked: briefLines(parked) });
  if (!brief?.plan) return [{ briefId: undefined, title: "", isLocked: false, ...read(brief ?? emptyBrief) }];
  return inPaneOrder(planRows(brief.plan, discussionId, revisions, implementations)).map(({ node, run }) => ({
    briefId: node.id, title: node.title, isLocked: run !== undefined, ...read(readDocument(emptyBrief, node.document) ?? emptyBrief),
  }));
}
