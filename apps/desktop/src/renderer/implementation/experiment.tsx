import { createContext, useContext, useId, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { experimentOf, experimentPaneWidths, isLive, type AgentDefault, type ExperimentRequest, type Implementation, type PassageComment } from "@octave/contracts";
import { Icon } from "../controls.tsx";
import { useContent, useWorkspaceStore } from "../workspace.ts";
import { entriesOf } from "../conversation/selectors.ts";
import { Button } from "../ui/button.tsx";
import { SubmitButton } from "../ui/submit-button.tsx";
import { Files, IsGrowing } from "../file-preview.tsx";
import { PathTips } from "../files/path-tip.tsx";
import { PlainMarkdown } from "../markdown.tsx";
import { usePaneDismissal } from "../pane-dismissal.ts";
import type { ImageTarget } from "../panes.ts";
import { ClampedMarkdown } from "./clamped-markdown.tsx";
import { Findings } from "./findings.tsx";
import { ResizeHandle } from "../resize-handle.tsx";
import "./experiment.css";

type View = { mode: "results" | "delivery"; id?: string };
type OpenFile = (discussionId: string, target: string, image?: ImageTarget) => void;
const Navigation = createContext<{ show: (view: View) => void; open: (id: string) => void; openFile: OpenFile } | null>(null);

/** Octave puts this between the question and the criteria of an experiment brief. */
const judge = "\n\nWhat to judge\n";

/** Paths in the texts of an experiment lead into its own checkout, also from Discussion. */
function ExperimentFiles({ work, children }: { work: Implementation | undefined; children: ReactNode }) {
  const nav = useContext(Navigation);
  if (!work || !nav) return children;
  const { discussionId } = work;
  return <Files value={{ discussionId, open: (target, image) => nav.openFile(discussionId, target, image) }}><PathTips discussionId={discussionId}>{children}</PathTips></Files>;
}

export function FindingsCard({ submissionId, entryId, children }: { submissionId: string; entryId: string; children: ReactNode }) {
  const nav = useContext(Navigation);
  const work = useWorkspaceStore(state => state.workspace?.implementations.find(item => experimentOf(item)?.shares.some(s => s.submissionId === submissionId)));
  const experiment = experimentOf(work);
  if (!nav || !work || !experiment) return children;
  const index = experiment.shares.findIndex(s => s.submissionId === submissionId);
  const share = experiment.shares[index]!;
  return <section className="experiment-card" data-message={entryId}>
    <button onClick={() => nav.open(work.discussionId)}>{work.scope.title} ↗</button> <small>Experiment · Update {index + 1}</small>
    <ExperimentFiles work={work}>
      <ClampedMarkdown className="experiment-findings" label="Findings" text={share.findings} />
      {share.note && <PlainMarkdown className="experiment-text experiment-note" text={share.note} />}
    </ExperimentFiles>
    <button onClick={() => nav.open(work.discussionId)}>{experiment.started ? "Open implementation" : "Open experiment"}</button>
    {work.scope.type === "goal" && !experiment.started && <button onClick={() => nav.show({ mode: "delivery", id: work.id })}>Review delivery brief</button>}
  </section>;
}

const Retained = ({ text }: { text: string }) => <div className="experiment-findings"><PlainMarkdown className="experiment-text" text={text} /></div>;

/** What the conversation keeps beside the pane, and what stays in sight of it beneath. The styles keep to the same numbers. */
const conversationWidth = 320;
const inSight = (all: number) => Math.min(48, all * 0.1);

/** The styles fit it to the window. Only a width that the person chose is kept, for every view and every experiment. */
function ExperimentPane({ ref, label, openedAt, onClose, children }: { ref: RefObject<HTMLElement | null>; label: string; openedAt: number; onClose: () => void; children: ReactNode }) {
  const close = () => {
    giveBackFocus();
    onClose();
  };
  const giveBackFocus = usePaneDismissal(ref, { openedAt, onClose: close });
  const id = useId();
  const [initial] = useState(() => useWorkspaceStore.getState().workspace?.experimentPaneWidth ?? null);
  const width = useRef(initial);
  const keep = (next: number | null) => {
    // The pane starts anew each time, and the next one begins with this width.
    useWorkspaceStore.getState().dispatch({ type: "experiment-pane-resized", width: next });
    return window.octave.saveExperimentPaneWidth(next);
  };
  const room = () => {
    const pane = ref.current!;
    const stage = pane.parentElement!;
    if (getComputedStyle(pane).position === "absolute") return Math.floor(stage.clientWidth - inSight(stage.clientWidth));
    // Another pane can stand beside this one, so only what the conversation can spare counts.
    return Math.floor(pane.getBoundingClientRect().width + stage.querySelector(":scope > .conversation")!.getBoundingClientRect().width - conversationWidth);
  };
  return (
    <aside id={id} className="experiment-pane" tabIndex={-1} ref={ref} aria-label={label} style={{ "--width": width.current === null ? undefined : `${width.current}px` } as CSSProperties}>
      <ResizeHandle className="divider" label={`Resize ${label}`} aria-controls={id} title="Drag or use ← → to resize. Double-click or press Enter to reset." width={width} pane={ref} property="--width" limits={experimentPaneWidths} side="right" room={room} clear={() => keep(null)} save={keep} />
      <header>{label}<button aria-label="Close pane" title="Close (Esc)" onClick={close}><Icon name="close" /></button></header>
      {children}
    </aside>
  );
}

interface WorkspaceProps {
  children: (pane: { show: (view: View) => void; close: () => void; visible: boolean; /** Opens a comment on the findings in the pane. False when they are not there. */ reveal: (comment: PassageComment) => boolean }) => ReactNode;
  work: Implementation | undefined;
  open: (id: string) => void;
  agent: AgentDefault;
  comments: PassageComment[];
  message: RefObject<HTMLTextAreaElement | null>;
  coreStopped: boolean;
  onNoteProblem: (problem: string) => void;
  /** Where it is in the order of the panes that were opened. */
  openedAt: number;
  onOpened: () => void;
  onFile: OpenFile;
}

export function ExperimentWorkspace({ children, work, open, agent, comments, message, coreStopped, onNoteProblem, openedAt, onOpened, onFile }: WorkspaceProps) {
  const [chosen, setView] = useState<View | null>();
  // An experiment starts with its pane open. The discussion of a new one can be on screen before the experiment itself is known.
  const view = chosen === undefined ? experimentOf(work) ? { mode: "results" as const, id: undefined } : null : chosen;
  const selected = useWorkspaceStore(state => state.workspace?.implementations.find(item => item.id === view?.id));
  const target = selected ?? work;
  const experiment = experimentOf(target);
  const latest = useWorkspaceStore(state => target && experiment && !experiment.started ? entriesOf(target.discussionId)(state).findLast(entry => entry.role === "agent") : undefined);
  useContent(experiment && !experiment.started ? target?.discussionId : undefined);
  const isWriting = useWorkspaceStore(state => !!latest && state.runs.some(run => run.id === latest.runId && isLive(run.status)));
  /** Comments go to the agent of the conversation beside the pane, so only its own findings take them. */
  const findings = view?.mode === "results" && target === work ? latest : undefined;
  const [wanted, setWanted] = useState<PassageComment>();
  const reveal = (comment: PassageComment) => {
    if (!findings || comment.entryId !== findings.id) return false;
    setWanted(comment);
    return true;
  };
  const [draft, setDraft] = useState<{ id: string; revision: number; text: string }>();
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const pane = useRef<HTMLElement>(null);
  const page = useRef<HTMLElement>(null);
  const [confirmation, setConfirmation] = useState<number>();
  const show = (next: View) => {
    setView(next);
    setProblem("");
    setConfirmation(undefined);
    requestAnimationFrame(() => {
      pane.current?.focus();
      page.current?.scrollTo(0, 0);
    });
  };
  /** From the conversation. Going from one view to another in the pane does not open it again. */
  const openPane = (next: View) => {
    onOpened();
    show(next);
  };
  const close = () => setView(null);
  const review = view?.mode === "delivery";
  const send = async (action: ExperimentRequest["action"]) => {
    if (!target || !experiment) return;
    setBusy(true);
    const result = await window.octave.implementations.experiment({
      implementationId: target.id, revision: String(action === "start" ? confirmation : experiment.revision),
      text: action === "save" ? draft?.text ?? "" : note, action, entryId: latest?.id ?? null,
      selection: agent ?? target.agent,
    }).catch((error: unknown) => { setProblem(String(error)); return undefined; });
    setBusy(false);
    setConfirmation(undefined);
    if (!result) return;
    if (result.status !== "saved") {
      setProblem(result?.status === "stale" ? "The brief changed. Review the latest revision." : "Could not continue. Check both sessions are idle and open, then retry.");
      return;
    }
    setProblem("");
    if (action === "save") setDraft(undefined);
    if (action === "share") { setNote(""); open(target.planningDiscussionId!); }
    if (action === "start") { show({ mode: "results" }); open(target.discussionId); }
  };
  const editing = draft && draft.id === target?.id ? draft : undefined;
  const title = experiment?.started ? "Implementation" : review ? "Delivery brief" : latest ? "Findings" : "Experiment brief";
  return <Navigation.Provider value={{ show: openPane, open, openFile: onFile }}>
    {children({ show: openPane, close, visible: !!view, reveal })}
    {view && <ExperimentPane ref={pane} label={title} openedAt={openedAt} onClose={close}>
      <ExperimentFiles work={target}>
      <article ref={page} tabIndex={0} aria-label={`${title} text`}>
        {target && experiment && <>
          {experiment.started ? <>
            <small className="experiment-progress">{target.completion?.status ?? "In progress"}</small><h2>{target.scope.title}</h2>
            <p>Delivery brief · Revision {experiment.revision}</p><PlainMarkdown className="experiment-text" text={experiment.requirements} />
            <b><Icon name="check" small /> Experiment retained</b>
            <details><summary>Review experiment findings</summary><PlainMarkdown className="experiment-text" text={experiment.question} />
              {experiment.shares.map(share => <Retained key={share.submissionId} text={share.findings} />)}
              {experiment.finalFindings && experiment.finalFindings !== experiment.shares.at(-1)?.findings && <Retained text={experiment.finalFindings} />}
            </details>
          </> : review ? <>
            <small>Shared with {work ? "Discussion" : "Experiment"} · Revision {experiment.revision}</small>
            <h2>{target.scope.title}</h2>
            {editing ? <>
              <label>Delivery requirements and acceptance checks<textarea value={editing.text} onChange={event => setDraft({ ...editing, text: event.target.value })} /></label>
              {editing.revision !== experiment.revision && <p>The brief changed. Review the latest revision before editing again.</p>}
              <button onClick={() => setDraft(undefined)}>Review latest revision</button>
              <Button disabled={busy || !editing.text.trim() || editing.revision !== experiment.revision} onClick={() => send("save")}>Save revision</Button>
            </> : <>
              <h3>Requirements and acceptance checks</h3><PlainMarkdown className="experiment-text" text={experiment.requirements} />
              <button onClick={() => setDraft({ id: target.id, revision: experiment.revision, text: experiment.requirements })}>{experiment.revision ? "Edit brief" : "Define delivery requirements"}</button>
            </>}
            <p>Existing worktree · {target.branch}</p>
            {confirmation !== undefined && (confirmation === experiment.revision ? <h3>Start implementation in this worktree?</h3> : <p>The brief changed. Review this revision before starting.</p>)}
          </> : <>
            {!latest && <PlainMarkdown className="experiment-text" text={experiment.question} />}
            {latest && <>
              <ClampedMarkdown className="experiment-question" label="Experiment brief" text={experiment.question} preview={experiment.question.split(judge)[0]!} />
              {findings && <IsGrowing value={isWriting}><Findings entry={findings} comments={comments} page={page} message={message} coreStopped={coreStopped} wanted={wanted} onShown={() => setWanted(undefined)} onNoteProblem={onNoteProblem} /></IsGrowing>}
              <small className="experiment-shared">{experiment.shares.length ? "Earlier findings shared · Discussion" : "Ready to share with Discussion"}</small>
              <details><summary>Add a note</summary><textarea aria-label="Optional note" placeholder="Add a note or share as is…" value={note} onChange={event => setNote(event.target.value)} /></details></>}
          </>}
        </>}
        {problem && <p role="alert">{problem}</p>}
      </article>
      </ExperimentFiles>
      <footer>
        {target && experiment && (experiment.started ? <button onClick={() => open(target.planningDiscussionId!)}>Open discussion</button>
        : review ? <>
          <button onClick={() => work ? show({ mode: "results" }) : close()}>Back</button>
          <SubmitButton className="primary" disabled={busy || !!editing || !experiment.revision} onClick={() => confirmation === experiment.revision ? send("start") : setConfirmation(experiment.revision)}>{confirmation === experiment.revision ? "Start implementation" : "Handoff…"}</SubmitButton>
        </> : <>
          {findings && comments.length > 0 && <button className="pending" title="Go to your message" onClick={() => message.current?.focus()}>{comments.length} {comments.length === 1 ? "comment" : "comments"} in your message</button>}
          {target.scope.type === "brief" ? latest && !isWriting && (experiment.shares.some(item => item.findings === latest.text)
            ? <small>Findings sent to Discussion</small>
            : <SubmitButton className="primary" disabled={busy} onClick={() => send("share")}>Submit findings</SubmitButton>) : <>
            <button onClick={() => show({ mode: "delivery", id: target.id })}>Review delivery brief</button>
            <SubmitButton className="primary" disabled={busy || !latest} onClick={() => send("share")}>{experiment.shares.length ? "Update Discussion" : "Share findings"}</SubmitButton>
          </>}
        </>)}
      </footer>
    </ExperimentPane>}
  </Navigation.Provider>;
}
