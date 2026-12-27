import { designReference, briefFileName, briefSections, maxMessageLength, renderBrief, withDesign, type AgentSelection, type Brief, type BriefRevision, type BriefSection, type DecisionRecord, type Discussion, type SuggestionChoice, type WorkspaceSnapshot } from "@octave/contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import { Dialog, Icon } from "./controls.tsx";
import type { DecisionDraft } from "./decision.tsx";
import { briefWorkOf } from "./handoff/brief-state.ts";
import { CompactHandoff } from "./handoff/compact.tsx";
import { DesignChoice } from "./handoff/design-choice.tsx";
import { DraftBar } from "./handoff/draft-bar.tsx";
import { DraftNotes } from "./handoff/draft-notes.tsx";
import { exportFolder } from "./handoff/export-folder.ts";
import "./handoff/handoff.css";
import { addItems, openSections } from "./handoff/merge.ts";
import { ReadyPanel } from "./handoff/ready-panel.tsx";
import { SuggestionsPanel, type Before } from "./handoff/suggestions-panel.tsx";
import { useDraft } from "./handoff/use-draft.ts";
import { isRunning, sectionNames } from "./handoff/words.ts";
import { HandoffNotes } from "./ideas/handoff-notes.tsx";
import { designsOf } from "./studio/studio-state.ts";

const hints: Record<BriefSection, string> = {
  goal: "What should change, and for whom?",
  openQuestions: "One per line",
  acceptanceChecks: "One per line",
  ruledOut: "One per line, with the reason",
  parked: "One per line",
};

type Tab = "preview" | "suggestions" | "ready";

/** What a section was before a choice, by draft. Kept while a decision takes the place of this dialog. */
const undoable = new Map<string, Partial<Record<BriefSection, Before>>>();

interface HandoffProps {
  records: boolean;
  disabled: boolean;
  discussion: Discussion;
  workspace: WorkspaceSnapshot;
  brief: Brief;
  /** The agent of the discussion. A draft uses it unless another one is chosen here. */
  agent: AgentSelection | null;
  onBrief: (brief: Brief) => void;
  onDecide: (decision: DecisionDraft) => void;
  onShow: (entryId: string) => void;
  onImplement: (revision: BriefRevision) => void;
  onOpen: (discussionId: string) => void;
  onClose: () => void;
}

export function Handoff({ records, disabled, discussion, workspace, brief: saved, agent, onBrief, onDecide, onShow, onImplement, onOpen, onClose }: HandoffProps) {
  const [status, setStatus] = useState("");
  const [tab, setTab] = useState<Tab>("preview");
  const [isExporting, setIsExporting] = useState(false);
  const [revisionId, setRevisionId] = useState<string>();
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState<string>();
  const designs = useMemo(() => designsOf(workspace.designs, discussion.id), [workspace.designs, discussion.id]);
  const approved = designs.find(designs.approvedId);
  const brief = { ...saved, artifacts: withDesign(saved, approved ? designReference(approved, designs.label(approved)) : null) };
  const { latest, suggested, revisions } = briefWorkOf(workspace.briefWork, discussion.id);
  const decisions = workspace.decisions.filter(({ discussionId, status }) => discussionId === discussion.id && status === "active");
  const markdown = renderBrief({ discussion, projects: workspace.projects, decisions, brief });
  const lastRevision = revisions.at(-1);
  const isApproved = lastRevision?.markdown === markdown;
  const drafting = useDraft({ discussionId: discussion.id, workspace, brief, agent, draft: latest, onGenerated: addAll });
  const busy = drafting.isStarting || isRunning(latest);
  const readyState =
    !brief.goal.trim() ? "Draft with the agent or edit the brief to add a goal."
    : !lastRevision ? "Approval opens implementation setup."
    : isApproved ? `Same as Ready ${lastRevision.number}.`
    : `Changed since Ready ${lastRevision.number}, which stays as it was.`;
  const openCount = suggested ? openSections(brief, suggested).length : 0;

  const report = (work: Promise<{ status: string }>, failed: string) =>
    work.then(
      (result) => setStatus(result.status === "accepted" ? "" : failed),
      () => setStatus(failed),
    );
  const change = (changes: Partial<Brief>) => {
    if (tab === "ready") setTab("preview");
    const next = { ...brief, ...changes };
    onBrief(next);
    void report(window.octave.saveBrief(discussion.id, next), "Your last change was not saved.");
  };
  const choose = (section: BriefSection, choice: SuggestionChoice | null, next: Brief, previous = brief) => {
    const known = undoable.get(suggested!.id) ?? {};
    undoable.set(suggested!.id, { ...known, [section]: choice ? { brief: previous, after: next[section] } : undefined });
    onBrief(next);
    return report(window.octave.briefs.choose(suggested!.id, section, choice, next), "Your last change was not saved.");
  };
  const undo = (section: BriefSection) => {
    const { brief: previous } = undoable.get(suggested!.id)?.[section] ?? { brief };
    const others = brief.evidence.filter((evidence) => evidence.section !== section);
    void choose(section, null, { ...brief, [section]: previous[section], evidence: [...others, ...previous.evidence.filter((evidence) => evidence.section === section)] });
  };
  function addAll() {
    let next = brief;
    for (const section of openSections(brief, suggested!)) {
      const added = addItems(next, section, suggested!.proposal![section]);
      if (!added) continue;
      void choose(section, "added", added, next);
      next = added;
    }
  }
  const submitting = useRef<((revision: BriefRevision) => void) | null>(null);
  const canApprove = !!brief.goal.trim() && !busy && !pending;
  const approve = async (after = onImplement) => {
    if (!canApprove || submitting.current) return;
    if (isApproved) return after(lastRevision);
    submitting.current = after;
    const id = `brief-${crypto.randomUUID()}`;
    setPending(id);
    const result = await window.octave.briefs.approve(discussion.id, id, brief, markdown).catch(() => undefined);
    if (result?.status === "accepted") return;
    submitting.current = null;
    setPending(undefined);
    setStatus(result?.reason === "out-of-date" ? "Something changed just now. Look at the preview again." : "The brief was not approved. Try again.");
  };
  const accepted = revisions.find(({ id }) => id === pending);
  useEffect(() => {
    if (accepted && submitting.current) {
      const after = submitting.current;
      submitting.current = null;
      setPending(undefined);
      after(accepted);
    }
  }, [accepted]);

  const copy = (text: string) =>
    void window.octave.copyText(text).then(
      () => setStatus("Copied"),
      () => setStatus("Could not copy the brief."),
    );
  const save = (name: string, text: string) =>
    void window.octave.exportBrief(name, text).then(
      (result) => setStatus({ saved: "Saved", cancelled: "", failed: "Could not write the file. Choose another folder." }[result.status]),
      () => setStatus("Could not save the brief."),
    );
  const saveFolder = async (id: string) => {
    setStatus("Exporting…");
    setIsExporting(true);
    setStatus(await exportFolder(id));
    setIsExporting(false);
  };
  const show = (next: Tab) => {
    setStatus("");
    setTab(next);
  };

  // A tab can lose what it shows only when another profile state is loaded.
  const revision = revisions.find(({ id }) => id === revisionId) ?? lastRevision;
  const shown = (tab === "suggestions" && !suggested) || (tab === "ready" && !revision) ? "preview" : tab;
  const tabs: { id: Tab; label: string; count?: number; isDisabled?: boolean }[] = [
    { id: "preview", label: "Preview" },
    { id: "suggestions", label: "Suggestions", count: openCount, isDisabled: !suggested },
    { id: "ready", label: "Ready", isDisabled: !revision },
  ];

  if (!records) return <CompactHandoff
    discussion={discussion} workspace={workspace} brief={brief} agent={agent} disabled={disabled}
    drafting={drafting} latest={latest} busy={busy} pending={!!pending} status={status}
    design={approved && { revision: approved, label: designs.label(approved) }}
    ready={isApproved ? lastRevision : undefined} onApprove={approve} onSave={change}
    onOpen={onOpen} onClose={onClose}
  />;

  return (
    <Dialog label="Handoff" className="handoff" onClose={onClose} onKeyDown={(event) => {
      if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.nativeEvent.isComposing || event.currentTarget.querySelector(":popover-open")) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || busy || pending) return;
      if (shown === "ready" && revision) onImplement(revision);
      if (shown === "preview") void approve();
    }}>
      <div className="brief-side">
        <div className="brief-fields">
          <div className="brief-heading">
            <h2>Handoff</h2>
            <button className="quiet" aria-expanded={editing} onClick={() => setEditing(!editing)}>
              <Icon name="pen" /> {editing ? "Done editing" : "Edit brief"}
            </button>
          </div>
          <p className="lead">Draft a brief from this discussion, then review it before implementation.</p>
          {approved && <DesignChoice revision={approved} label={designs.label(approved)} />}
          {editing && briefSections.map((section) => (
            <div key={section}>
              <label className="field-label" htmlFor={`brief-${section}`}>
                {sectionNames[section]}
              </label>
              <textarea id={`brief-${section}`} rows={section === "ruledOut" || section === "parked" ? 2 : 3} placeholder={hints[section]} maxLength={maxMessageLength} value={brief[section]} onChange={({ target }) => change({ [section]: target.value })} />
            </div>
          ))}
          <HandoffNotes discussion={discussion} workspace={workspace} goal={brief.goal} onGoal={(goal) => change({ goal })} />
          <DraftNotes discussion={discussion} workspace={workspace} includedNoteIds={brief.includedNoteIds} onInclude={(includedNoteIds) => change({ includedNoteIds })} />
          <fieldset>
            <legend className="field-label">Decisions</legend>
            {decisions.length === 0 && <p className="none">None yet.</p>}
            {decisions.map((decision) => (
              <DecisionRow
                key={decision.id}
                decision={decision}
                isIncluded={!brief.excludedDecisionIds.includes(decision.id)}
                onInclude={(isIncluded) => change({ excludedDecisionIds: isIncluded ? brief.excludedDecisionIds.filter((id) => id !== decision.id) : [...brief.excludedDecisionIds, decision.id] })}
                onEdit={() => onDecide({ record: decision, isNew: false })}
              />
            ))}
            <button
              className="outline add-decision"
              onClick={() => onDecide({ record: { id: `decision-${crypto.randomUUID()}`, discussionId: discussion.id, sourceEntryId: null, text: "", rationale: "", status: "active" }, isNew: true })}
            >
              <Icon name="plus" /> Add a decision
            </button>
          </fieldset>
        </div>
        <DraftBar
          workspace={workspace}
          agent={drafting.agent}
          onAgent={drafting.choose}
          inspected={drafting.inspected}
          draft={latest}
          openCount={openCount}
          problem={drafting.problem}
          isStarting={drafting.isStarting}
          onDraft={() => { show("preview"); void drafting.start(); }}
          onStop={() => void drafting.stop()}
          onReview={() => show("suggestions")}
        />
      </div>
      <div className="brief-preview">
        <div className="brief-tabs" role="group" aria-label="Show">
          {tabs.map(({ id, label, count = 0, isDisabled = false }) => (
            <button key={id} type="button" aria-pressed={shown === id} disabled={isDisabled} onClick={() => show(id)}>
              {label}
              {count > 0 && <span className="brief-tab-count">{count}</span>}
            </button>
          ))}
        </div>
        {shown === "suggestions" && <SuggestionsPanel brief={brief} draft={suggested!} before={undoable.get(suggested!.id) ?? {}} onChoose={(section, choice, next) => void choose(section, choice, next)} onUndo={undo} onAddAll={addAll} onShow={onShow} />}
        {shown === "ready" && <ReadyPanel revisions={revisions} revision={revision!} workspace={workspace} status={status} onChoose={setRevisionId} onCopy={copy} onSave={save} designs={designs} isExporting={isExporting} onSaveFolder={(id) => void saveFolder(id)} onImplement={onImplement} onOpen={onOpen} />}
        {shown === "preview" && (
          <>
            {busy ? (
              <div className="brief-skeleton" role="status" aria-label="Generating brief">
                {briefSections.map((section) => <div key={section}><b /><i /><i /></div>)}
              </div>
            ) : (
              <pre tabIndex={0} aria-label="Brief preview">
                {markdown}
              </pre>
            )}
            {/* An answer to a button takes the place of the state for a moment, so nothing below moves. */}
            <p className="brief-ready-state" role="status">
              {busy ? "Generating brief…" : status || readyState}
            </p>
            <footer>
              <button className="outline" onClick={() => save(briefFileName(discussion.title), markdown)}>
                Save as…
              </button>
              <button className="outline" onClick={() => copy(markdown)}>
                Copy Markdown
              </button>
              <button className="primary" aria-keyshortcuts="Meta+Enter Control+Enter" disabled={!canApprove} onClick={() => void approve()}>
                {isApproved ? "Implement now" : "Approve & implement"} <kbd aria-hidden="true">⌘↵</kbd>
              </button>
            </footer>
          </>
        )}
      </div>
    </Dialog>
  );
}

function DecisionRow({ decision, isIncluded, onInclude, onEdit }: { decision: DecisionRecord; isIncluded: boolean; onInclude: (isIncluded: boolean) => void; onEdit: () => void }) {
  return (
    <div className="decision-row">
      <label>
        <input type="checkbox" checked={isIncluded} onChange={({ target }) => onInclude(target.checked)} />
        <span>{decision.text}</span>
      </label>
      <button className="quiet" aria-label={`Edit decision: ${decision.text}`} onClick={onEdit}>
        Edit
      </button>
    </div>
  );
}
