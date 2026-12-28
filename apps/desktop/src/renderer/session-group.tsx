import type { Discussion } from "@octave/contracts";
import { useId, useState, type ReactNode } from "react";
import { Icon } from "./controls.tsx";

interface Props {
  parent: Discussion;
  hasUnread: boolean;
  actions: (discussion: Discussion) => ReactNode;
  sessions: Discussion[];
  active: Discussion[];
  selectedId: string | undefined;
  onSelect: (id: string) => void;
  render: (discussion: Discussion) => ReactNode;
  children: (selectParent: () => void, collapsed?: boolean, representsSelection?: boolean) => ReactNode;
}

export function SessionGroup({ parent, hasUnread, actions, sessions, active, selectedId, onSelect, render, children }: Props) {
  const id = useId();
  // A new launch or the last merge resets a manual toggle. Run updates do not.
  const key = active.map(({ id }) => id).sort().join(",");
  const [toggle, setToggle] = useState<{ key: string; open: boolean }>();
  if (toggle && toggle.key !== key) setToggle(undefined);
  const open = toggle?.open ?? active.length > 0;
  function selectParent() {
    if (!open && hasUnread) setToggle({ key, open: true });
    onSelect(parent.id);
  }
  if (!sessions.length) return <div className="session-row">{children(selectParent)}{actions(parent)}</div>;
  const current = sessions.some(({ id }) => id === selectedId);
  return (
    <>
      <div className="session-row session-parent">
        <button className="session-toggle" aria-label="Implementation sessions" aria-description={parent.title} aria-controls={id} aria-expanded={open} onClick={() => setToggle({ key, open: !open })}>
          <Icon name="disclosure" />
        </button>
        {children(selectParent, !open, !open && current)}
        {actions(parent)}
      </div>
      <div id={id} className="sessions" inert={!open}>
        <ul>
          {sessions.map((session) => (
            <li className="session-row" key={session.id}>
              <button className="discussion" aria-current={open && selectedId === session.id} onClick={() => onSelect(session.id)}>
                {render(session)}
              </button>
              {actions(session)}
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}
