import type { Discussion } from "@octave/contracts";
import { useLayoutEffect, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import { describeCount } from "./brief/progress.ts";
import { AgentLogo, hasLogo } from "./agent-logo.tsx";
import { Icon } from "./controls.tsx";
import { Elapsed } from "./conversation/check.tsx";
import { RunnerSign } from "./runner-sign.tsx";
import { isReplying, sessionStatus } from "./session-status.ts";
import { TerminalSign } from "./terminal/terminal-sign.tsx";
import { useWorkspaceStore } from "./workspace.ts";

function ActivityRing({ status, selected }: { status: string | undefined; selected: boolean }) {
  const previous = useRef(status);
  const ring = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const changed = previous.current !== status;
    previous.current = status;
    if (!changed || selected || !ring.current || !document.hasFocus() || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const element = ring.current;
    element.classList.add("ring");
    return () => element.classList.remove("ring");
  }, [status, selected]);

  if (status !== "New" && status !== "Question" && status !== "Failed") return null;
  return <span key={status} aria-hidden="true" ref={ring} data-activity={status} />;
}

/** What kind of session a row is. An open and a closed row show the same. */
export function SessionIcon({ id }: { id: string }) {
  const isImplementation = useWorkspaceStore(state => sessionStatus(state).parents.has(id));
  const isExperiment = useWorkspaceStore(state => sessionStatus(state).experiments.has(id));
  if (!isImplementation) return <span className="discussion-marker"><Icon name="discussion" small /></span>;
  return <Icon name={isExperiment ? "experimentSession" : "implementation"} small label={isExperiment ? "Experiment session" : "Implementation"} />;
}

export function SessionLabel({ discussion, project, home, linked = false, ring = false, selected, implementation, grouped, collapsed, below = [] }: {
  discussion: Discussion;
  /** Below the title, in a list that several projects share. */
  project?: string | undefined;
  home?: string | undefined;
  linked?: boolean;
  ring?: boolean;
  selected: boolean;
  implementation: boolean;
  grouped: boolean;
  collapsed?: boolean | undefined;
  /** The open implementations that a folded row speaks for. */
  below?: readonly Discussion[];
}) {
  const status = useWorkspaceStore(state => sessionStatus(state).statuses.get(discussion.id));
  const summary = useWorkspaceStore(state => grouped && sessionStatus(state).summaries.get(discussion.id));
  const check = useWorkspaceStore(state => status === "Working" && sessionStatus(state).checks.get(discussion.id));
  const ownAttention = status === "Question" || status === "New" || status === "Failed";
  // Unfolded, each session shows its own reply. Folded, the summary includes it.
  const showSummary = !!summary && !(collapsed === false && isReplying(status)) && (!ownAttention || (collapsed === true && summary === "Question"));
  const shown = showSummary && !check ? summary : status;
  // The count says how much is left.
  const label = shown === "Unfinished" ? "" : shown;
  const agentId = useWorkspaceStore(state => {
    if (label !== "Working") return undefined;
    const { agents, groupAgents } = sessionStatus(state);
    return (showSummary && !check ? groupAgents : agents).get(discussion.id);
  });
  // The sessions below say it too.
  const foldedStatus = collapsed === false && showSummary && !check;
  return (
    <>
      {ring && <ActivityRing status={status} selected={selected} />}
      {/* In a project, an arrow takes the place of a discussion's icon. */}
      {(implementation || collapsed === undefined || project !== undefined) && <SessionIcon id={discussion.id} />}
      {project === undefined
        ? <span className="title" title={discussion.title}>{discussion.title}</span>
        : <span className="title" title={`${discussion.title} — ${project}`}><span>{discussion.title}</span><span className="project-name">{project}</span></span>}
      <TerminalSign discussionIds={[discussion.id, ...below.map(({ id }) => id)]} />
      <RunnerSign discussion={discussion} below={below} />
      {linked && (!label || foldedStatus) ? <small className="link">from {home}</small> : label && (
        <small data-status={label} aria-hidden={foldedStatus}>
          {label === "Working" && <><Icon name="working" small /><span className="working-text">Working</span></>}
          {agentId && <WorkingAgent id={agentId} />}
          {label === "Merged" && <Icon name="check" small />}
          {check ? <Elapsed check={check} /> : label !== "Working" && label}
        </small>
      )}
      <BriefCount discussionId={discussion.id} />
    </>
  );
}

/** Also after every session of the discussion is closed. */
export function BriefCount({ discussionId }: { discussionId: string }) {
  const count = useWorkspaceStore(useShallow(state => sessionStatus(state).briefCounts.get(discussionId)));
  if (count === undefined) return null;
  const words = count ? describeCount(count) : "Brief progress is not available";
  return <span className="brief-count" role="img" aria-label={words} title={words}>{count ? `${count.done}/${count.total}` : "–"}</span>;
}

function WorkingAgent({ id }: { id: string }) {
  const name = useWorkspaceStore(state => state.workspace?.catalog.backends.find(backend => backend.id === id)?.name);
  // The logo already gives assistive technology the name.
  return name && hasLogo(id) && <><AgentLogo id={id} name={name} size={13} /><span className="agent-name" aria-hidden="true">{name}</span></>;
}
