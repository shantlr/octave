import { useState, type ReactNode } from "react";
import type { Discussion } from "@octave/contracts";
import { Icon } from "../controls.tsx";
import { sessionStatus } from "../session-status.ts";
import { useWorkspaceStore } from "../workspace.ts";
import { sidebarTree } from "./sidebar-tree.ts";
import type { ShownBrief } from "./use-brief.ts";

export interface BriefNavigation {
  shown: ShownBrief | undefined;
  onOpen: (brief: ShownBrief) => void;
}

interface Props extends BriefNavigation {
  parent: Discussion;
  sessions: Discussion[];
  render: (session: Discussion, badge: ReactNode, description?: string) => ReactNode;
}

// Compress only the horizontal step when nested forks would crowd out the title.
const column = (depth: number, offset = -0.75) => depth ? `calc(${41 + offset}px + ${depth - 1} * var(--step))` : "19px";

export function BriefRows({ parent, sessions, shown, onOpen, render }: Props) {
  const discussionId = parent.id;
  const closed = parent.closedAt !== null;
  const tree = useWorkspaceStore(state => sessionStatus(state).briefTrees.get(discussionId));
  const drafts = useWorkspaceStore(state => sessionStatus(state).briefDrafts.get(discussionId));
  // Keep the rows in place until the closed group folds.
  const [previous, setPrevious] = useState({ tree, drafts });
  if (!closed && (previous.tree !== tree || previous.drafts !== drafts)) setPrevious({ tree, drafts });
  const plan = closed ? previous.tree : tree;
  const [focused, setFocused] = useState<string>();
  const required = plan?.find(item => item.id === focused)?.requires;
  const rows = sidebarTree(sessions, plan ?? [], (closed ? previous.drafts : drafts) ?? []);
  const levels = Math.max(1, ...rows.map(row => row.depth));
  return rows.map(({ session, brief, depth, rails, straight, children, last, description, detached }) => {
    const id = brief?.id;
    const extra = (brief?.requires?.length ?? 0) - 1;
    const badge = extra > 0 && <b className="more-required" aria-label={`${extra} more prerequisite${extra === 1 ? "" : "s"}`}>+{extra}</b>;
    const title = brief?.title;
    const isExperiment = brief?.type === "experiment";
    return (
      <li key={session?.id ?? `draft-${id}`} inert={!session && closed} className={session && "session-row"}
        data-straight={straight || undefined} data-deep={depth > 1 || undefined}
        data-detached={detached || undefined} data-tree={plan ? "" : undefined} data-required={(id && required?.includes(id)) || undefined}
        style={plan ? { "--step": `min(19px, (100cqw - 136px) / ${levels})`, "--indent": column(depth + 1, -7), "--rail": column(depth) } as React.CSSProperties : undefined}
        onFocus={event => setFocused(event.target.matches(".discussion:focus-visible, .draft-brief:focus-visible") ? id : undefined)}
        onBlur={() => setFocused(undefined)}>
        {session ? render(session, badge, description) : (
          <button type="button" className="draft-brief" aria-description={description} aria-label={`${isExperiment ? "Experiment brief" : "Brief"}: ${title}, Not started`} aria-pressed={shown?.discussionId === discussionId && (id === undefined || shown.briefId === id)} title={`Open ${isExperiment ? "experiment brief" : "brief"}: ${title}${description ? " — " + description : ""}`} onClick={() => onOpen({ discussionId, briefId: id })}>
            <Icon name={isExperiment ? "experiment" : "brief"} small />
            <span className="title">{title}</span>
            {badge}
            <small>Not started</small>
          </button>
        )}
        {plan ? <>
          {detached && <span className="tree-return" aria-hidden="true">↳</span>}
          {rails.map(level => <span key={level} className="tree-line" style={{ left: column(level) }} aria-hidden="true" />)}
          {!last && <span className="tree-line" style={{ left: column(depth) }} aria-hidden="true" />}
          {children && <span className="tree-line" style={{ left: column(depth + 1), top: 24.5 }} aria-hidden="true" />}
        </> : <span className="session-rail" aria-hidden="true" />}
      </li>
    );
  });
}
