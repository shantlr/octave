import { sessionStatus } from "./session-status.ts";
import { useWorkspaceStore } from "./workspace.ts";
import type { SessionButton } from "./session-selection.tsx";
import type { Discussion } from "@octave/contracts";
import { useId, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { Icon } from "./controls.tsx";

interface Props {
  parent: Discussion;
  sessionButton: SessionButton;
  actions: (discussion: Discussion) => ReactNode;
  sessions: Discussion[];
  selectedId: string | undefined;
  onSelect: (id: string) => void;
  render: (discussion: Discussion) => ReactNode;
  children: (selectParent: () => void, collapsed?: boolean, representsSelection?: boolean) => ReactNode;
}

export function SessionGroup({ parent, actions, sessionButton, sessions, selectedId, onSelect, render, children }: Props) {
  const id = useId();
  // A new launch or the last merge resets a manual toggle. Run updates do not.
  const key = useWorkspaceStore(state => sessions.filter(item => sessionStatus(state).active.has(item.id)).map(item => item.id).sort().join(","));
  const [toggle, setToggle] = useState<{ key: string; open: boolean }>();
  if (toggle && toggle.key !== key) setToggle(undefined);
  const open = toggle?.open ?? key.length > 0;
  const drafts = useWorkspaceStore(useShallow(state => sessionStatus(state).briefDrafts.get(parent.id) ?? []));
  function selectParent() {
    if (!open && sessionStatus(useWorkspaceStore.getState()).summaries.get(parent.id) === "New") setToggle({ key, open: true });
    onSelect(parent.id);
  }
  if (!sessions.length) return <div className="session-row" data-group-end>{children(selectParent)}{actions(parent)}</div>;
  const current = sessions.some(({ id }) => id === selectedId);
  return (
    <>
      <div className="session-row session-parent" data-group-end={!open || undefined}>
        <button className="session-toggle" aria-label="Implementation sessions" aria-description={parent.title} aria-controls={id} aria-expanded={open} onClick={() => setToggle({ key, open: !open })}>
          <Icon name="disclosure" />
        </button>
        {children(selectParent, !open, !open && current)}
        {actions(parent)}
      </div>
      <div id={id} className="sessions" inert={!open}>
        <ul>
          {sessions.map((session, index) => (
            <li className="session-row" key={session.id} data-group-end={open && !drafts.length && index === sessions.length - 1 || undefined}>
              <button className="discussion" aria-current={open && selectedId === session.id} {...sessionButton(session.id, () => onSelect(session.id))}>
                {render(session)}
              </button>
              {actions(session)}
            </li>
          ))}
          {drafts.map((title, index) => <li className="draft-brief" key={index}><span title={title}>{title}</span><small>Draft</small></li>)}
        </ul>
      </div>
    </>
  );
}
