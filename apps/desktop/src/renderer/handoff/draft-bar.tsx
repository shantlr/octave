import type { AgentSelection, BriefDraft, BriefResults, WorkspaceSnapshot } from "@octave/contracts";
import { useId, useState } from "react";
import { AgentFields, describeAgent } from "../agent-choice.tsx";
import { Icon } from "../controls.tsx";
import { ReplyDetails } from "../reply-details.tsx";
import { describeFailure, describeInput, describeProblem, isRunning, isShortened } from "./words.ts";

interface DraftBarProps {
  workspace: WorkspaceSnapshot;
  agent: AgentSelection | null;
  onAgent: (agent: AgentSelection) => void;
  inspected: Extract<BriefResults["brief.inspect"], { status: "loaded" }> | undefined;
  draft: BriefDraft | undefined;
  /** Sections of the last suggestions that wait for a choice. */
  openCount: number;
  /** Why the last request did not start or stop. */
  problem: string;
  isStarting: boolean;
  onDraft: () => void;
  onStop: () => void;
  onReview: () => void;
  onSources: () => void;
}

const nothing = () => {};

/** Keeps its height, whatever it says, so an answer that comes late moves nothing. */
export function DraftBar({ workspace, agent, onAgent, inspected, draft, openCount, problem, isStarting, onDraft, onStop, onReview, onSources }: DraftBarProps) {
  const id = useId();
  const [isOpen, setIsOpen] = useState(false);
  const { catalog } = workspace;
  const isBusy = isRunning(draft);
  const cannot = inspected?.problem ? describeProblem(inspected.problem) : "";
  // Suggestions that wait are worth a word, also when the agent chosen now could not draft them.
  const hasNews = cannot === "" || openCount > 0;
  const backendName = catalog.backends.find((backend) => backend.id === draft?.agent.backendId)?.name ?? "";
  return (
    <section className="draft-bar" aria-label="Draft with agent">
      <div className="draft-actions">
        {isBusy ? (
          <button type="button" className="outline" disabled={draft?.status === "stopping"} onClick={onStop}>
            {draft?.status === "stopping" ? "Stopping…" : "Stop drafting"}
          </button>
        ) : (
          <button type="button" className="outline" disabled={isStarting || !inspected || cannot !== ""} onClick={onDraft}>
            <Icon name="sparkle" /> Draft with agent
          </button>
        )}
        <button type="button" className="quiet agent" aria-label="Agent for the draft" popoverTarget={id} disabled={isBusy}>
          <span>{agent ? describeAgent(catalog, agent) : "Choose an agent"}</span>
          <Icon name="down" />
        </button>
        <div id={id} popover="auto" className="popover agent-popover" onToggle={(event) => setIsOpen(event.newState === "open")}>
          {/* Asks the backends what they offer, so it exists only while it is open. */}
          {isOpen && <AgentFields catalog={catalog} value={agent ?? "none"} others={agent ? [] : [{ value: "none", label: "Choose an agent" }]} onChange={(value) => typeof value !== "string" && onAgent(value)} />}
          <small>Only for drafts. The agent of the discussion stays the same.</small>
        </div>
        {draft?.usage && !isBusy && <ReplyDetails label="Draft details" run={draft} backendName={backendName} onHold={nothing} />}
      </div>
      <div className="draft-status">
        <p role="status" className={problem || (!isBusy && (cannot || draft?.status === "failed" || draft?.researchIncomplete)) ? "problem" : ""}>
          {problem || (isBusy ? `${draft?.status === "stopping" ? "Stopping" : "Drafting"}. You can go on writing, and nothing changes by itself.` : [...(hasNews ? [describeOutcome(draft, openCount, workspace)] : []), cannot].filter(Boolean).join(" "))}
        </p>
        <div className="draft-links">
          {openCount > 0 && !isBusy && (
            <button type="button" className="quiet" onClick={onReview}>
              Review suggestions
            </button>
          )}
          {inspected && (
            <button type="button" className="quiet" onClick={onSources}>
              Reads {describeInput(inspected.input)}
              {isShortened(inspected.input) && ", shortened"}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

function describeOutcome(draft: BriefDraft | undefined, openCount: number, workspace: WorkspaceSnapshot) {
  switch (draft?.status) {
    case "failed":
      return `${describeFailure(draft.failure!)} Your brief did not change.`;
    case "cancelled":
      return "Stopped. Your brief did not change.";
    case "completed": {
      if (draft.researchIncomplete) return "Some research was blocked or failed. Check the suggestions against their sources.";
      const model = describeAgent(workspace.catalog, { ...draft.agent, modelId: draft.effectiveAgent?.modelId ?? draft.agent.modelId });
      return openCount === 0 ? `Drafted by ${model}.` : `${openCount === 1 ? "1 section" : `${openCount} sections`} to review, drafted by ${model}.`;
    }
    default:
      return "The agent can research your project and the web. You decide what to keep.";
  }
}
