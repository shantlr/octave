import { ClosedRows } from "./closed-rows.tsx";
import { sessionStatus } from "./session-status.ts";
import { useWorkspaceStore } from "./workspace.ts";
import type { SessionButton } from "./session-selection.tsx";
import type { Discussion } from "@octave/contracts";
import { useContext, useId, useState, type DOMAttributes, type ReactNode } from "react";
import { Icon } from "./controls.tsx";

interface Props {
  parent: Discussion;
  rowEvents: DOMAttributes<HTMLDivElement>;
  sessionButton: SessionButton;
  actions: (discussion: Discussion) => ReactNode;
  /** The briefs that nobody started, below the sessions. */
  drafts: (discussion: Discussion) => ReactNode;
  sessions: Discussion[];
  selectedId: string | undefined;
  onSelect: (id: string) => void;
  render: (discussion: Discussion) => ReactNode;
  children: (selectParent: () => void, collapsed?: boolean, representsSelection?: boolean) => ReactNode;
}

export function SessionGroup({ parent, rowEvents, actions, drafts, sessionButton, sessions, selectedId, onSelect, render, children }: Props) {
  const id = useId();
  const closed = useContext(ClosedRows);
  const replacement = closed(parent);
  // A new launch or the last merge resets a manual toggle. Run updates do not.
  const key = useWorkspaceStore(state => sessions.filter(item => sessionStatus(state).active.has(item.id)).map(item => item.id).sort().join(","));
  const [toggle, setToggle] = useState<{ key: string; open: boolean }>();
  if (toggle && toggle.key !== key) setToggle(undefined);
  const open = toggle?.open ?? key.length > 0;
  const hasDrafts = useWorkspaceStore(state => sessionStatus(state).briefDrafts.has(parent.id));
  const [hadDrafts, setHadDrafts] = useState(hasDrafts);
  if (!replacement && hasDrafts !== hadDrafts) setHadDrafts(hasDrafts);
  function selectParent() {
    if (!open && sessionStatus(useWorkspaceStore.getState()).summaries.get(parent.id) === "New") setToggle({ key, open: true });
    onSelect(parent.id);
  }
  if (!sessions.length && !hadDrafts) return replacement ?? <div {...rowEvents} className="session-row" data-group-end>{children(selectParent)}{actions(parent)}</div>;
  const current = sessions.some(({ id }) => id === selectedId);
  return (
    <>
      <div {...(replacement ? {} : rowEvents)} className="session-row session-parent" data-group-end={!open || undefined}>
        <button className="session-toggle" aria-label={sessions.length ? "Implementation sessions" : "Briefs"} aria-description={parent.title} aria-controls={id} aria-expanded={open} onClick={() => setToggle({ key, open: !open })}>
          <Icon name="disclosure" small />
        </button>
        {/* Without sessions below, the row speaks only for itself, folded or not. */}
        {replacement ?? <>
          {children(selectParent, sessions.length ? !open : undefined, !open && current)}
          {actions(parent)}
        </>}
      </div>
      <div id={id} className="sessions" inert={!open}>
        <ul>
          {sessions.map(session => (
            <li className="session-row" key={session.id}>
              {closed(session) ?? <>
                <button className="discussion" aria-current={open && selectedId === session.id} {...sessionButton(session.id, () => onSelect(session.id))}>
                  {render(session)}
                </button>
                <span className="session-rail" aria-hidden="true" />
                {actions(session)}
              </>}
            </li>
          ))}
          {drafts(parent)}
        </ul>
      </div>
    </>
  );
}
