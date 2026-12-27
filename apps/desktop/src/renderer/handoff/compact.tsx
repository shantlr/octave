import { branchNameOf, briefLines, findSelectionProblem, includedDecisions, type AgentSelection, type Brief, type BriefDraft, type BriefRevision, type DesignRevision, type Discussion, type WorkspaceSnapshot } from "@octave/contracts";
import { Fragment, useEffect, useRef, useState } from "react";
import { Dialog, Icon } from "../controls.tsx";
import { LaunchDialog } from "../implementation/launch-dialog.tsx";
import { useLaunchRepository } from "../implementation/launch-repository.tsx";
import { explainLaunch } from "../implementation/words.ts";
import { DesignChoice } from "./design-choice.tsx";
import { documentText, lists, readDocument } from "./document.ts";
import { followShortcut } from "../shortcuts.ts";
import { Settings } from "./settings.tsx";
import type { useDraft } from "./use-draft.ts";
import { describeFailure, describeProblem, sectionNames } from "./words.ts";
import "./compact.css";

interface Props {
  discussion: Discussion;
  workspace: WorkspaceSnapshot;
  brief: Brief;
  agent: AgentSelection | null;
  design: { revision: DesignRevision; label: string } | null | undefined;
  latest: BriefDraft | undefined;
  ready: BriefRevision | undefined;
  drafting: ReturnType<typeof useDraft>;
  busy: boolean;
  disabled: boolean;
  pending: boolean;
  status: string;
  onApprove: (after: (revision: BriefRevision) => void) => Promise<void>;
  onSave: (brief: Brief) => void;
  onOpen: (id: string) => void;
  onClose: () => void;
}

export function CompactHandoff({ discussion, workspace, brief, agent, design, latest, ready, drafting, busy, pending, disabled, status, onApprove, onSave, onOpen, onClose }: Props) {
  const projectIds = [discussion.homeProjectId, ...discussion.linkedProjectIds];
  const { repository, branch, base, launch, refreshing } = useLaunchRepository(workspace, projectIds);
  const project = workspace.projects.find(({ id }) => id === (repository?.projectId ?? discussion.homeProjectId));
  useEffect(() => void window.octave.refreshCatalog().catch(() => {}), []);
  const [selection, choose] = useState(agent);
  const [permissionChoice, setPermissions] = useState<{ projectId: string; auto: boolean }>();
  const permissions = permissionChoice && permissionChoice.projectId === project?.id ? permissionChoice.auto : undefined;
  const [setup, setSetup] = useState<BriefRevision>();
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState("");
  const [launchId] = useState(() => `launch-${crypto.randomUUID()}`);
  const [text, edit] = useState<string>();
  const pen = useRef<HTMLButtonElement>(null);
  const editing = text !== undefined;
  const empty = !brief.goal.trim();
  const locked = starting || pending || disabled;
  const decisions = includedDecisions({ discussion, decisions: workspace.decisions, brief });
  const repositoryName = repository && branch ? repository.name + " / " + branchNameOf(branch.ref) : "";
  const configure = !launch || !selection || findSelectionProblem(workspace.catalog, selection);
  const draftProblem = drafting.inspected?.problem;
  const message = problem || status || (empty && drafting.problem) || (!busy && empty && !editing && (
    draftProblem ? describeProblem(draftProblem) : latest?.failure ? describeFailure(latest.failure) :
    latest?.proposal ? "Review the draft in Decisions & brief history. Your saved text is unchanged." : "Generate a brief from this discussion or use the pen to write one."
  ));
  const cannotSubmit = busy || locked || (editing ? !text.trim() : empty ? !drafting.inspected || !!draftProblem : refreshing);

  const cancel = () => {
    edit(undefined);
    setProblem("");
    requestAnimationFrame(() => pen.current?.focus());
  };
  const submit = () => {
    if (cannotSubmit) return;
    setProblem("");
    if (editing) {
      const next = readDocument(brief, text);
      if (!next?.goal) return setProblem(next ? "Enter the goal before the first heading." : "A section is too long. Shorten it before saving.");
      onSave(next);
      cancel();
    } else if (empty) {
      void drafting.start();
    } else {
      void onApprove(async (revision) => {
        if (!launch || !selection || configure) return setSetup(revision);
        setStarting(true);
        const result = await window.octave.implementations.launch({
          launchId, source: { type: "brief", revisionId: revision.id }, ...launch, selection,
          ...(permissions !== undefined && { autoPermissions: permissions }), setupCommand: base?.setupCommand ?? null,
        }).catch(() => undefined);
        if (result?.status === "accepted") return onOpen(result.discussionId);
        setStarting(false);
        setProblem(explainLaunch(result));
      });
    }
  };

  if (setup) return <LaunchDialog intent={{ type: "brief", revision: setup, projectIds }} agent={selection} workspace={workspace} disabled={disabled} onLaunched={onOpen} onClose={onClose} initialPermissions={permissionChoice} />;

  return <Dialog label="Handoff" className="compact-brief" isChanged={editing} onClose={() => {
    if (editing) cancel();
    else if (!pending && !starting) onClose();
  }} onKeyDown={(event) => {
    if (event.nativeEvent.isComposing || event.defaultPrevented || followShortcut(event) || event.currentTarget.querySelector(":popover-open")) return;
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) submit();
  }}>
    <header>
      <strong>Handoff</strong>
      {repositoryName && <small title={"New worktree from " + repositoryName}><svg width="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6"><circle cx="5" cy="4" r="2"/><circle cx="5" cy="16" r="2"/><circle cx="15" cy="4" r="2"/><path d="M5 6v8M15 6c0 7-10 2-10 8"/></svg>{repositoryName}</small>}
      {!busy && !editing && <button ref={pen} className="quiet" title="Edit brief" aria-label="Edit brief" disabled={locked} onClick={() => edit(documentText(brief))}><Icon name="pen" /></button>}
    </header>
    {editing && <nav><Icon name="sparkle" />Editing draft</nav>}
    <article>
      <h1>{discussion.title}</h1>
      {busy ? <div className="loading-brief" role="status" aria-label="Generating brief">
        {[97,58,29,73,61,68,51,21,44].map((width, i) => <i key={width} className={i === 2 || i === 7 ? "heading" : i > 2 && i < 7 ? "point" : ""} style={{width: width+"%"}} />)}
      </div> : editing ? <textarea autoFocus aria-label="Brief" value={text} onChange={(event) => edit(event.target.value)} /> :
      <div aria-label="Brief preview">
        <p>{brief.goal}</p>
        {lists.map((key) => briefLines(brief[key]).length > 0 && <Fragment key={key}>
          <h2>{sectionNames[key]}</h2>
          <ul>{briefLines(brief[key]).map((line, i) => <li key={i}>{line}</li>)}</ul>
        </Fragment>)}
      </div>}
      {!busy && decisions.length > 0 && <><h2>Decisions</h2><ul>{decisions.map(({ id, text, rationale }) => <li key={id}>{text}{rationale && " · " + rationale}</li>)}</ul></>}
      {message && <p role="status">{message}</p>}
      {design && <DesignChoice {...design} inline />}
    </article>
    <footer>
      {!editing && <fieldset><Settings catalog={workspace.catalog} pins={workspace.pinnedModels} agent={selection} disabled={locked} choose={(value) => {
        choose(value);
        if (empty && !busy) drafting.choose(value);
      }} auto={permissions ?? !!project?.autoPermissions} permissions={(auto) => project && setPermissions({ projectId: project.id, auto })} /></fieldset>}
      {busy ? <><small>Drafting…</small><button className="quiet" disabled={drafting.isStarting || latest?.status === "stopping"} onClick={() => void drafting.stop()}>Stop</button></> : <>
        {editing && <><small>Esc to cancel</small><button className="quiet" onClick={cancel}>Cancel</button></>}
        <button className="primary" aria-keyshortcuts="Meta+Enter Control+Enter" disabled={cannotSubmit} onClick={submit}>
          {editing ? "Save changes" : empty ? "Generate handoff" : locked ? "Starting…" : ready ? "Start implementation" : configure ? "Approve & configure" : "Approve & start"}<kbd aria-hidden>⌘↵</kbd>
        </button>
      </>}
    </footer>
  </Dialog>;
}
