import { sessionStatus } from "./session-status.ts";
import { useWorkspaceStore } from "./workspace.ts";
import type { WorkspaceData } from "./workspace-state.ts";
import type { Discussion } from "@octave/contracts";
import { create } from "zustand";
import { OpenBriefs } from "./brief/open-briefs.tsx";
import { openBriefs } from "./brief/progress.ts";
import { useShortcuts } from "./ui/keys.ts";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Checkbox, Dialog, DialogPresence, Icon, Menu } from "./controls.tsx";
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

/** What the header of a discussion wants the sidebar to ask. */
const wanted = create<{ discussionId?: string | undefined }>(() => ({}));

/** False when no brief is open, and nothing has to be asked. */
export function askBeforeClosing(discussionId: string) {
  if (!openBriefs(useWorkspaceStore.getState().workspace, discussionId).length) return false;
  wanted.setState({ discussionId });
  return true;
}

interface Selection {
  parent: Discussion;
  /** Those that were open at the start. They stay in view while a dialog fades out. */
  children: Discussion[];
  checked: Set<string>;
  /** The project whose row has the warning below it. Without one, a dialog asks. */
  place: string | undefined;
}

interface Options {
  stopped: boolean;
  selectedId: string | undefined;
  onSelect: (id: string) => void;
  /** Unfolds a project that has a row of the discussion, and names it. */
  reveal: (discussion: Discussion) => string;
}

/** A linked project's sidebar may show only part of the family. */
function openChildren(workspace: WorkspaceData | undefined, parentId: string) {
  const ids = new Set(workspace?.implementations.filter(work => work.planningDiscussionId === parentId).map(work => work.discussionId));
  return workspace?.discussions.filter(child => ids.has(child.id) && child.closedAt === null) ?? [];
}

export function useSessionClose({ stopped, selectedId, onSelect, reveal }: Options) {
  const [selection, setSelection] = useState<Selection>();
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState("");
  const [closed, setClosed] = useState<{ ids: string[]; wasSelected: boolean; problem?: string }>();
  const generation = useRef(0);
  const pending = useRef(false);
  useEffect(() => {
    const hide = () => document.querySelector<HTMLElement>(".session-row :popover-open")?.hidePopover();
    window.addEventListener("resize", hide);
    return () => window.removeEventListener("resize", hide);
  }, []);

  const isGone = useWorkspaceStore(({ workspace }) => !!selection?.place && !workspace?.discussions.some(({ id, closedAt }) => id === selection.parent.id && closedAt === null));
  if (isGone) dismissWarning();
  const isReopened = useWorkspaceStore(({ workspace }) => !!closed && !!workspace?.discussions.some(({ id, closedAt }) => id === closed.ids[0] && closedAt === null));

  function dismiss() {
    if (pending.current) return;
    if (selection?.place) dismissWarning();
    else setLeaving(true);
  }

  // An error left without its warning would open a dialog of its own.
  function dismissWarning() {
    setSelection(undefined);
    setError("");
  }

  async function close(parent: Discussion, childIds: string[], isWarned = false) {
    if (pending.current) return;
    pending.current = true;
    const wasSelected = [parent.id, ...childIds].includes(selectedId ?? "");
    const outcome = await closeSession(parent.id, childIds);
    pending.current = false;
    if (outcome === "closed") {
      if (isWarned) {
        dismissWarning();
        setClosed({ ids: [parent.id, ...childIds], wasSelected });
      } else if (selection) setLeaving(true);
    } else {
      setError(outcome === "running"
        ? "Work is still running. Wait for it to finish, then try again."
        : "Could not close the session. Try again.");
    }
  }

  async function undo() {
    if (!closed || pending.current) return;
    pending.current = true;
    const left: string[] = [];
    for (const id of closed.ids) {
      const result = await window.octave.reopenDiscussion(id).catch(() => undefined);
      if (result?.status !== "accepted") left.push(id);
    }
    pending.current = false;
    if (closed.wasSelected && !left.includes(closed.ids[0]!)) onSelect(closed.ids[0]!);
    setClosed(left.length ? { ...closed, ids: left, problem: "Could not reopen everything. Try again, or use the history of the project." } : undefined);
  }

  function request(parent: Discussion, place: string) {
    const { workspace } = useWorkspaceStore.getState();
    if (!workspace || pending.current) return;
    // A second menu can open before the previous dialog has finished fading.
    generation.current++;
    setLeaving(false);
    setError("");
    setSelection(undefined);
    setClosed(undefined);
    const children = openChildren(workspace, parent.id);
    const isUnfinished = openBriefs(workspace, parent.id).length > 0;
    if (!children.length && !isUnfinished) return void close(parent, []);
    const busy = sessionStatus(useWorkspaceStore.getState()).busy;
    setSelection({ parent, children, checked: new Set(children.filter(child => !busy.has(child.id)).map(child => child.id)), place: isUnfinished ? place : undefined });
  }

  const wantedId = wanted(state => state.discussionId);
  const ask = useEffectEvent((id: string) => {
    wanted.setState({ discussionId: undefined });
    const parent = useWorkspaceStore.getState().workspace?.discussions.find(discussion => discussion.id === id);
    if (parent) request(parent, reveal(parent));
  });
  useEffect(() => {
    if (wantedId) ask(wantedId);
  }, [wantedId]);

  /** The menu of a session. `children` come before Close. */
  function actions(session: Discussion, place: string, children: ReactNode) {
    return <SessionActions session={session} stopped={stopped} request={() => request(session, place)}>{children}</SessionActions>;
  }

  const choices = { setSelection, stopped, error, dismiss };
  function warning(parent: Discussion, place: string) {
    if (selection?.parent.id !== parent.id || selection.place !== place) return null;
    return <CloseWarning key={generation.current} {...choices} selection={selection} close={(session, childIds) => void close(session, childIds, true)} />;
  }

  const key = generation.current;
  const dialog = !selection?.place && (selection || error) && (
    <DialogPresence key={key} isLeaving={leaving} onGone={() => {
      if (key !== generation.current) return;
      setSelection(undefined);
      setError("");
      setLeaving(false);
    }}>
      <CloseDialog {...choices} selection={selection} close={(parent, childIds) => void close(parent, childIds)} />
    </DialogPresence>
  );
  const notice = closed && !isReopened && (
    <div role="status" className="close-notice">{closed.problem ?? "Discussion closed."} <button disabled={stopped} onClick={() => void undo()}>Undo</button></div>
  );
  return { actions, warning, dialog, notice };
}

function SessionActions({ session, stopped, request, children }: { session: Discussion; stopped: boolean; request: () => void; children: ReactNode }) {
  const running = useWorkspaceStore(state => sessionStatus(state).busy.has(session.id));
  return (
    <Menu label="Session actions" description={session.title} className="session-more" icon={<Icon name="more" />} shortcuts={[noteKey, closeKey]}>
      {children}
      <button aria-keyshortcuts={ariaKeys(closeKey)} disabled={stopped || running} title={running ? "Stop the agent first" : undefined} onClick={() => request()}>
        <Icon name="close" /> Close <kbd aria-hidden>{label(closeKey)}</kbd>
      </button>
    </Menu>
  );
}

interface ChoiceProps {
  selection: Selection | undefined;
  setSelection: (selection: Selection) => void;
  stopped: boolean;
  error: string;
  dismiss: () => void;
  close: (parent: Discussion, childIds: string[]) => void;
}

function useCloseChoices({ selection, setSelection, stopped, close }: ChoiceProps) {
  const { workspace, busy, statuses } = useWorkspaceStore(sessionStatus);
  // Work can start while the question is open. The person decides whether to include it.
  const children = selection ? [...selection.children, ...openChildren(workspace, selection.parent.id).filter(({ id }) => !selection.children.some(child => child.id === id))] : [];
  const selected = children.map(({ id }) => id).filter(id => selection?.checked.has(id) && !busy.has(id));
  const isRunning = !!selection && busy.has(selection.parent.id);
  const disabled = stopped || !selection || isRunning;
  return {
    titles: selection ? openBriefs(workspace, selection.parent.id) : [],
    children: children.map(({ id, title }) => ({
      id, title, status: statuses.get(id), isBusy: busy.has(id), isChecked: selected.includes(id),
      check(isChecked: boolean) {
        const checked = new Set(selection!.checked);
        if (isChecked) checked.add(id);
        else checked.delete(id);
        setSelection({ ...selection!, checked });
      },
    })),
    disabled,
    isRunning,
    action: selected.length ? `Close ${selected.length + 1} sessions` : "Close discussion only",
    confirm() {
      if (!disabled) close(selection.parent, selected);
    },
  };
}

const historyNote = (children: { isBusy: boolean }[]) => `${children.some(({ isBusy }) => isBusy) ? "Running sessions stay open. " : ""}You can reopen closed sessions from history.`;

function CloseWarning(props: ChoiceProps & { selection: Selection }) {
  const { selection, error, dismiss } = props;
  const { titles, children, disabled, isRunning, action, confirm } = useCloseChoices(props);
  const section = useRef<HTMLElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  // After the menu has closed and given the focus back to its button.
  useLayoutEffect(() => {
    cancel.current?.focus({ preventScroll: true });
    section.current?.scrollIntoView({ block: "nearest" });
  }, []);
  function leave() {
    // The button is gone after this, and the focus would be lost with it.
    section.current?.closest("li")?.querySelector<HTMLElement>(".session-more")?.focus();
    dismiss();
  }
  useShortcuts("interaction", [{ key: "Escape", editing: true, run: leave }]);
  useShortcuts(section, [{ ...send, editing: true, run: confirm }]);
  return (
    <section ref={section} className="close-warning" role="group" aria-label={`Close ${selection.parent.title}`}>
      <h2>Close discussion?</h2>
      <OpenBriefs titles={titles} />
      {children.map(({ id, title, status, isBusy, isChecked, check }) => (
        <label key={id}>
          <Checkbox disabled={isBusy} checked={isChecked} onChange={event => check(event.target.checked)} />
          <span title={title}>Also close {title}</span>
          <small data-status={status}>{status}</small>
        </label>
      ))}
      <p className="history-hint">{historyNote(children)}</p>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button ref={cancel} onClick={leave}>Cancel</button>
        <button className="primary" disabled={disabled} title={isRunning ? "Stop the agent first" : label(send)} aria-keyshortcuts={ariaKeys(send)} onClick={confirm}>{action}</button>
      </footer>
    </section>
  );
}

function CloseDialog(props: ChoiceProps) {
  const { selection, error, dismiss } = props;
  const { children, disabled, action, confirm } = useCloseChoices(props);
  return (
    <Dialog label="Close discussion" className="session-close" onClose={dismiss} shortcuts={[{ ...send, editing: true, run: confirm }]}>
      <h2>{selection ? "Close discussion?" : "Session still open"}</h2>
      {selection && <>
        <p className="lead">{selection.parent.title}</p>
        <h3>Also close</h3>
        {children.map(({ id, title, status, isBusy, isChecked, check }) => (
          <label key={id}>
            <Checkbox disabled={isBusy} checked={isChecked} onChange={event => check(event.target.checked)} />
            <span>{title}</span>
            <small>{status}</small>
          </label>
        ))}
        <p className="session-note">{historyNote(children)}</p>
      </>}
      {error && <p role="alert">{error}</p>}
      <footer>
        <button className="quiet" onClick={dismiss}>{selection ? "Cancel" : "OK"}</button>
        {selection && <button className="primary" disabled={disabled} onClick={confirm}>
          {action} <kbd>{isMac ? "⌘ ↵" : "Ctrl ↵"}</kbd>
        </button>}
      </footer>
    </Dialog>
  );
}
