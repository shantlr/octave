import { useWorkspaceFields } from "../workspace.ts";
import { useRuns, useEntryOrder } from "../conversation/selectors.ts";
import { isLive, type AgentDefault, type Discussion, type KnowledgePreview, type PastKnowledge, type Run } from "@octave/contracts";
import { useEffect, useState } from "react";
import { Icon } from "../controls.tsx";
import { RightPane } from "../right-pane.tsx";
import { KnowledgeEntry, type ItemActions } from "./knowledge-item.tsx";
import { useEdits, usePreview, type KnowledgeControl } from "./use-knowledge.ts";
import { describeSession, pastUses, uses, whyNot } from "./words.ts";
import { Button } from "../ui/button.tsx";

const paneWidths = { min: 280, max: 560, initial: 360 };

interface KnowledgePaneProps {
  discussion: Discussion;
  agent: AgentDefault;
  memoryVersion: number;
  control: KnowledgeControl;
  coreStopped: boolean;
  onShow: ItemActions["onShow"];
}

/** What the agent is told besides the message. Looking at it uses no agent. */
export function KnowledgePane({ discussion, agent, memoryVersion, control, coreStopped, onShow }: KnowledgePaneProps) {
  const workspace = useWorkspaceFields(({ projects, comments, codeComments, decisions }) => ({ projects, comments, codeComments, decisions }));
  const { id } = discussion;
  const [tab, setTab] = useState<"next" | "related">("next");
  const { preview, problem, reload } = usePreview({ discussion, workspace, agent, memoryVersion, disabled: coreStopped });
  const { notice, isSaving, save, undo } = useEdits({ discussionId: id, preview, projects: workspace.projects, reload });
  const actions: ItemActions = {
    discussionId: id,
    projects: workspace.projects,
    disabled: coreStopped || isSaving,
    correction: control.correctionOf(id),
    onCorrection: (correction) => control.setCorrection(id, correction),
    save,
    onShow,
  };

  return (
    <RightPane className="knowledge" label="Knowledge" resizeLabel="Resize Knowledge" initialWidth={control.paneWidth ?? paneWidths.initial} limits={paneWidths} onWidth={control.savePaneWidth} onClose={() => control.toggle(id)}>
      <header>
        <h2>Knowledge</h2>
        <button type="button" className="quiet" aria-label="Close Knowledge" title="Close (Esc)" onClick={() => control.toggle(id)}>
          <Icon name="close" />
        </button>
      </header>
      <div className="viewports" role="group" aria-label="What to show">
        <button type="button" aria-pressed={tab === "next"} onClick={() => setTab("next")}>
          For the next reply
        </button>
        <button type="button" aria-pressed={tab === "related"} onClick={() => setTab("related")}>
          Related history
        </button>
      </div>
      <div className="knowledge-body">
        {problem && (
          <p role="alert">
            {problem !== "failed" && problem.reason === "decisions-too-long"
              ? `Decisions take ${problem.characters.toLocaleString("en")} of ${problem.limit.toLocaleString("en")} characters, so a new agent session cannot start. Shorten or withdraw some in Handoff.`
              : "The knowledge could not be read. Close this and try again."}
          </p>
        )}
        {!problem && preview && tab === "next" && <Next preview={preview} discussionId={id} memoryVersion={memoryVersion} actions={actions} />}
        {!problem && preview && tab === "related" && <Related preview={preview} actions={actions} />}
      </div>
      {notice && (
        <p className="knowledge-notice" role={notice.isProblem ? "alert" : "status"}>
          <span>{notice.text}</span>
          {undo && (
            <Button type="button" className="quiet" disabled={actions.disabled} onClick={undo}>
              Undo
            </Button>
          )}
        </p>
      )}
    </RightPane>
  );
}

const exception = "Something narrower on this topic holds here instead, where the two disagree.";

function Next({ preview, discussionId, memoryVersion, actions }: { preview: KnowledgePreview; discussionId: string; memoryVersion: number; actions: ItemActions }) {
  const { used, excluded, session, context, before, after, limit } = preview;
  const runs = useRuns(discussionId);
  const isWorking = runs.some(({ status }) => isLive(status));
  return (
    <>
      <p className="lead">{isWorking ? "The agent is working. A message to it now brings no new knowledge. This applies from the next reply." : describeSession(session, used)}</p>
      <ul>
        {used.map(({ item, use, hasException }) => (
          <KnowledgeEntry key={item.id} item={item} status={uses[use]} note={hasException && exception} actions={actions} />
        ))}
      </ul>
      {excluded.length > 0 && (
        <section aria-label="Excluded here">
          <h3>Excluded here</h3>
          <ul>
            {excluded.map((item) => (
              <KnowledgeEntry key={item.id} item={item} status="Not used in this discussion" isExcluded actions={actions} />
            ))}
          </ul>
        </section>
      )}
      {(before !== "" || after !== "") && (
        <details>
          <summary>Exact text · {(before.length + after.length).toLocaleString("en")} characters</summary>
          <p>
            Knowledge takes {context.length.toLocaleString("en")} of {limit.toLocaleString("en")} characters.
          </p>
          {before !== "" && <pre aria-label="Before your message">{before}</pre>}
          <p className="message-place">Your message</p>
          {after !== "" && <pre aria-label="After your message">{after}</pre>}
        </details>
      )}
      <Past runs={runs} discussionId={discussionId} memoryVersion={memoryVersion} actions={actions} />
    </>
  );
}

function Related({ preview: { related }, actions }: { preview: KnowledgePreview; actions: ItemActions }) {
  if (related.length === 0) return <p className="lead">There is nothing else. Dropped and unsettled ideas will stand here.</p>;
  return (
    <>
      <p className="lead">The agent does not get these.</p>
      <ul>
        {related.map((entry) => (
          <KnowledgeEntry key={entry.item.id} item={entry.item} status={whyNot(entry)} actions={actions} />
        ))}
      </ul>
    </>
  );
}

const pastRuns = 10;

function Past({ runs, discussionId, memoryVersion, actions }: { runs: Run[]; discussionId: string; memoryVersion: number; actions: ItemActions }) {
  const entries = useEntryOrder(discussionId);
  if (runs.length === 0) return null;
  return (
    <section aria-label="Sent earlier">
      <h3>Sent earlier</h3>
      {runs
        .slice(-pastRuns)
        .toReversed()
        .map(({ id }) => (
          <PastRun key={id} runId={id} title={entries.find(({ runId, role }) => runId === id && role === "user")?.prompt?.trim().split("\n")[0] ?? "Message"} discussionId={discussionId} memoryVersion={memoryVersion} actions={actions} />
        ))}
    </section>
  );
}

function PastRun({ runId, title, discussionId, memoryVersion, actions }: { runId: string; title: string; discussionId: string; memoryVersion: number; actions: ItemActions }) {
  const [isOpen, setIsOpen] = useState(false);
  const [loaded, setLoaded] = useState<{ version: number; past: PastKnowledge | "failed" }>();
  // Knowledge can change in the background. What someone has open stays open, and is read again.
  useEffect(() => {
    if (!isOpen) return;
    let isCurrent = true;
    const keep = (past: PastKnowledge | "failed") => isCurrent && setLoaded({ version: memoryVersion, past });
    void window.octave.memory.getPast(discussionId, runId).then(keep, () => keep("failed"));
    return () => {
      isCurrent = false;
    };
  }, [isOpen, memoryVersion, discussionId, runId]);
  // Something may have been taken back since, so an older answer is not shown again.
  const past = loaded?.version === memoryVersion ? loaded.past : undefined;
  return (
    <details onToggle={({ currentTarget }) => setIsOpen(currentTarget.open)}>
      <summary title={title}>{title}</summary>
      {past && (past === "failed" ? <p role="alert">This could not be read. Close it and try again.</p> : past.status === "rejected" ? <p>Octave kept no record for this message.</p> : <PastItems place={runId} past={past} actions={actions} />)}
    </details>
  );
}

function PastItems({ past: { used, goneCount, characters }, place, actions }: { place: string; past: Extract<PastKnowledge, { status: "loaded" }>; actions: ItemActions }) {
  return (
    <>
      {used.length + goneCount === 0 && <p>It went out without project knowledge.</p>}
      <ul>
        {used.map(({ item, use, isChangedSince }) => (
          <KnowledgeEntry key={item.id} item={item} place={place} status={pastUses[use]} note={isChangedSince && "Changed since. This is how it reads now."} actions={actions} />
        ))}
      </ul>
      {goneCount > 0 && <p>{goneCount === 1 ? "One more was taken back since." : `${goneCount} more were taken back since.`}</p>}
      {characters > 0 && <p>{characters.toLocaleString("en")} characters were added to the message.</p>}
    </>
  );
}
