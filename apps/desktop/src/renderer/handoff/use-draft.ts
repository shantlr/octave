import type { AgentSelection, Brief, BriefDraft, BriefResults, WorkspaceSnapshot } from "@octave/contracts";
import { useEffect, useState } from "react";
import { ensureSaved } from "../ideas/written-notes.ts";
import { describeProblem } from "./words.ts";

/** Which agent drafts, by discussion. It is a choice for this window, and the discussion keeps its own agent. */
const chosenAgents = new Map<string, AgentSelection>();

interface DraftOptions {
  discussionId: string;
  workspace: WorkspaceSnapshot;
  brief: Brief;
  agent: AgentSelection | null;
  draft: BriefDraft | undefined;
}

export function useDraft({ discussionId, workspace, brief, agent, draft }: DraftOptions) {
  const [chosen, setChosen] = useState(chosenAgents.get(discussionId));
  const [inspected, setInspected] = useState<Extract<BriefResults["brief.inspect"], { status: "loaded" }>>();
  const [problem, setProblem] = useState("");
  const [isStarting, setIsStarting] = useState(false);
  const selection = chosen ?? agent;
  const { runs, decisions, catalog, ideas } = workspace;
  const { excludedDecisionIds, includedNoteIds } = brief;

  // The core chooses what is read, so the window shows its answer instead of working it out a second time.
  useEffect(() => {
    let isCurrent = true;
    window.octave.briefs.inspect(discussionId, selection, { excludedDecisionIds, includedNoteIds }).then(
      (result) => isCurrent && result.status === "loaded" && setInspected(result),
      () => {},
    );
    return () => {
      isCurrent = false;
    };
  }, [discussionId, selection, excludedDecisionIds, includedNoteIds, runs, decisions, catalog, ideas.notes]);

  const start = async () => {
    if (!selection || isStarting) return;
    setIsStarting(true);
    setProblem("");
    try {
      if ((await Promise.all(includedNoteIds.map(ensureSaved))).includes(false)) return setProblem("The last words of a note are not saved, so nothing was sent. Try again.");
      const result = await window.octave.briefs.draft(discussionId, `draft-${crypto.randomUUID()}`, selection, brief);
      if (result.status === "accepted") return;
      const { reason } = result.problem;
      setProblem(reason === "draft-active" ? "A draft is already on its way." : reason === "unknown-design" ? "This design cannot be part of the brief, so the draft did not start. Untick it and try again." : reason === "unknown-discussion" || reason === "id-conflict" ? "The draft did not start. Try again." : describeProblem(result.problem as Parameters<typeof describeProblem>[0]));
    } catch {
      setProblem("The draft did not start. Try again.");
    } finally {
      setIsStarting(false);
    }
  };

  const stop = async () => {
    const result = await window.octave.briefs.cancelDraft(draft!.id).catch(() => undefined);
    // One that has just ended needs no stop.
    if (!result) setProblem("The draft could not be stopped. Try again.");
  };

  return {
    agent: selection,
    choose: (next: AgentSelection) => {
      chosenAgents.set(discussionId, next);
      setChosen(next);
      setProblem("");
    },
    inspected,
    problem,
    isStarting,
    start,
    stop,
  };
}
