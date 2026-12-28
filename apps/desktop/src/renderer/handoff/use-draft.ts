import { useRuns } from "../conversation/selectors.ts";
import type { WorkspaceData } from "../workspace-state.ts";
import { briefSections, unlessOff, type AgentSelection, type Brief, type BriefDraft, type BriefResults } from "@octave/contracts";
import { useEffect, useEffectEvent, useState } from "react";
import { ensureSaved } from "../ideas/written-notes.ts";
import { describeProblem } from "./words.ts";

/** Which agent drafts, by discussion. It is a choice for this window, and the discussion keeps its own agent. */
const chosenAgents = new Map<string, AgentSelection>();

// Only populate a newly requested draft, even if the dialog was closed during generation.
const requested = new Map<string, { id: string; inputs: string }>();

interface DraftOptions {
  discussionId: string;
  workspace: WorkspaceData;
  brief: Brief;
  agent: AgentSelection | null;
  draft: BriefDraft | undefined;
  onGenerated: () => void;
}

export function useDraft({ discussionId, workspace, brief, agent, draft, onGenerated }: DraftOptions) {
  const [chosen, setChosen] = useState(chosenAgents.get(discussionId));
  const [inspected, setInspected] = useState<Extract<BriefResults["brief.inspect"], { status: "loaded" }>>();
  const [problem, setProblem] = useState("");
  const [isStarting, setIsStarting] = useState(false);
  const selection = unlessOff(workspace.catalog, chosen ?? null) ?? agent;
  const runs = useRuns(discussionId);
  const { decisions, catalog, ideas } = workspace;
  const { excludedDecisionIds, includedNoteIds } = brief;

  // Compare by value so reopening the dialog with the same records is safe.
  const inputs = () => JSON.stringify({
    excludedDecisionIds,
    includedNoteIds,
    decisions: decisions.filter((decision) => decision.discussionId === discussionId && decision.status === "active" && !excludedDecisionIds.includes(decision.id)),
    notes: ideas.notes.filter((note) => !note.isRemoved && includedNoteIds.includes(note.id)).map(({ id, text }) => [id, text]),
  });

  const populate = useEffectEvent(onGenerated);
  useEffect(() => {
    const request = requested.get(discussionId);
    if (!draft || request?.id !== draft.id || draft.status === "running" || draft.status === "stopping") return;
    requested.delete(discussionId);
    // A changed selection or text leaves the proposal available for explicit review.
    if (draft.proposal && request.inputs === inputs() && briefSections.every((key) => !draft.base[key] && !brief[key])) populate();
  }, [discussionId, draft, brief, decisions, ideas.notes]);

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
    // Disabling or replacing the focused draft button would send the next shortcut to the page.
    document.activeElement?.closest("dialog")?.focus();
    setIsStarting(true);
    setProblem("");
    try {
      if ((await Promise.all(includedNoteIds.map(ensureSaved))).includes(false)) return setProblem("The last words of a note are not saved, so nothing was sent. Try again.");
      const id = `draft-${crypto.randomUUID()}`;
      requested.set(discussionId, { id, inputs: inputs() });
      const result = await window.octave.briefs.draft(discussionId, id, selection, brief);
      if (result.status === "accepted") return;
      const { reason } = result.problem;
      setProblem(reason === "draft-active" ? "A draft is already on its way." : reason === "out-of-date" ? "The agent changed the brief just now. Look at it again before you draft." : reason === "unknown-design" ? "This design cannot be part of the brief, so the draft did not start. Check the approved design and try again." : reason === "unknown-discussion" || reason === "id-conflict" ? "The draft did not start. Try again." : describeProblem(result.problem as Parameters<typeof describeProblem>[0]));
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
