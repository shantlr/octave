import { sessionStatus } from "./session-status.ts";
import { useWorkspaceStore } from "./workspace.ts";
import type { Discussion } from "@octave/contracts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Dialog, DialogPresence, Icon, Menu } from "./controls.tsx";
import { ariaKeys, closeKey, isMac, label, noteKey, send } from "./shortcuts.ts";

export async function closeSession(id: string, childIds: string[] = []) {
  try {
    const result = await window.octave.closeDiscussion(id, childIds);
    if (result.status === "accepted") return "closed";
    if (result.reason === "run-active" || result.reason === "draft-active") return "running";
    return "failed";
  } catch {
    return "failed";
  }
}

interface Selection {
  parent: Discussion;
  children: Discussion[];
  checked: Set<string>;
}

export function useSessionClose(stopped: boolean) {
  const [selection, setSelection] = useState<Selection>();
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const pending = useRef(false);
  useEffect(() => {
    const hide = () => document.querySelector<HTMLElement>(".session-row :popover-open")?.hidePopover();
    window.addEventListener("resize", hide);
    return () => window.removeEventListener("resize", hide);
  }, []);

  function dismiss() {
    if (!pending.current) setLeaving(true);
  }

  async function close(parent: Discussion, childIds: string[]) {
    if (pending.current) return;
    pending.current = true;
    const outcome = await closeSession(parent.id, childIds);
    pending.current = false;
    if (outcome === "closed") {
      if (selection) setLeaving(true);
    } else {
      setError(outcome === "running"
        ? "Work is still running. Wait for it to finish, then try again."
        : "Could not close the session. Try again.");
    }
  }

  function request(parent: Discussion) {
    const { workspace } = useWorkspaceStore.getState();
    if (!workspace || pending.current) return;
    // A second menu can open before the previous dialog has finished fading.
    generation.current++;
    setLeaving(false);
    setError("");
    setSelection(undefined);
    // A linked project's sidebar may show only part of the family.
    const ids = new Set(workspace.implementations.filter(work => work.planningDiscussionId === parent.id).map(work => work.discussionId));
    const children = workspace.discussions.filter(child => ids.has(child.id) && child.closedAt === null);
    if (!children.length) return void close(parent, []);
    const busy = sessionStatus(useWorkspaceStore.getState()).busy;
    setSelection({ parent, children, checked: new Set(children.filter(child => !busy.has(child.id)).map(child => child.id)) });
  }

  /** The menu of a session. `children` come before Close. */
  function actions(session: Discussion, children: ReactNode) {
    return <SessionActions session={session} stopped={stopped} request={request}>{children}</SessionActions>;
  }

  const key = generation.current;
  const dialog = (selection || error) && (
    <DialogPresence key={key} isLeaving={leaving} onGone={() => {
      if (key !== generation.current) return;
      setSelection(undefined);
      setError("");
      setLeaving(false);
    }}>
      <CloseDialog selection={selection} setSelection={setSelection} stopped={stopped} error={error} dismiss={dismiss} close={close} />
    </DialogPresence>
  );
  return { actions, dialog };
}

function SessionActions({ session, stopped, request, children }: { session: Discussion; stopped: boolean; request: (session: Discussion) => void; children: ReactNode }) {
  const running = useWorkspaceStore(state => sessionStatus(state).busy.has(session.id));
  return (
    <Menu label="Session actions" description={session.title} className="session-more" icon={<Icon name="more" />} shortcuts={[noteKey, closeKey]}>
      {children}
      <button aria-keyshortcuts={ariaKeys(closeKey)} disabled={stopped || running} title={running ? "Stop the agent first" : undefined} onClick={() => request(session)}>
        <Icon name="close" /> Close <kbd aria-hidden>{label(closeKey)}</kbd>
      </button>
    </Menu>
  );
}

function CloseDialog({ selection, setSelection, stopped, error, dismiss, close }: {
  selection: Selection | undefined;
  setSelection: (selection: Selection) => void;
  stopped: boolean;
  error: string;
  dismiss: () => void;
  close: (parent: Discussion, childIds: string[]) => Promise<void>;
}) {
  const { busy, statuses } = useWorkspaceStore(sessionStatus);
  const selected = [...(selection?.checked ?? [])].filter(id => !busy.has(id));
  const disabled = stopped || !selection || busy.has(selection.parent.id);
  const confirm = () => {
    if (!disabled) void close(selection.parent, selected);
  };
  return (
    <Dialog label="Close discussion" className="session-close" onClose={dismiss} shortcuts={[{ ...send, editing: true, run: confirm }]}>
      <h2>{selection ? "Close discussion?" : "Session still open"}</h2>
      {selection && <>
        <p className="lead">{selection.parent.title}</p>
        <h3>Also close</h3>
        {selection.children.map(child => (
          <label key={child.id}>
            <input type="checkbox" disabled={busy.has(child.id)} checked={selected.includes(child.id)} onChange={event => {
              const checked = new Set(selection.checked);
              if (event.target.checked) checked.add(child.id);
              else checked.delete(child.id);
              setSelection({ ...selection, checked });
            }} />
            <span>{child.title}</span>
            <small>{statuses.get(child.id)}</small>
          </label>
        ))}
        <p className="session-note">
          {selection.children.some(child => busy.has(child.id)) && "Running sessions stay open. "}
          You can reopen closed sessions from history.
        </p>
      </>}
      {error && <p role="alert">{error}</p>}
      <footer>
        <button className="quiet" onClick={dismiss}>{selection ? "Cancel" : "OK"}</button>
        {selection && <button className="primary" disabled={disabled} onClick={confirm}>
          {selected.length ? `Close ${selected.length + 1} sessions` : "Close discussion only"} <kbd>{isMac ? "⌘ ↵" : "Ctrl ↵"}</kbd>
        </button>}
      </footer>
    </Dialog>
  );
}
