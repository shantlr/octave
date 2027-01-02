import { sessionStatus } from "./session-status.ts";
import { useWorkspaceStore } from "./workspace.ts";
import type { Discussion } from "@octave/contracts";
import { useRef, useState, type MouseEvent } from "react";
import { isSelected, toggleSelected, type Parents } from "./session-families.ts";
import type { BulkClosePlan } from "./bulk-close.ts";
import { BulkCloseDialog } from "./bulk-close-dialog.tsx";
import { DialogPresence, Icon } from "./controls.tsx";
import type { useClosedRows } from "./closed-rows.tsx";
import { ariaKeys, closeKey, isMac, label } from "./shortcuts.ts";
import { useShortcuts } from "./ui/keys.ts";
import { Button } from "./ui/button.tsx";

export type SessionButton = (id: string, open: () => void) => {
  "data-session": string;
  "aria-pressed": boolean | undefined;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
};

export function useSessionSelection(openSessions: Discussion[], parents: Parents, stopped: boolean, covered: boolean, closed: ReturnType<typeof useClosedRows>) {
  // Only what the person picked. Implementation sessions follow their brainstorm without being in here.
  const [selected, setSelected] = useState(new Set<string>());
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [confirmation, setConfirmation] = useState<{ key: number; selected: ReadonlySet<string>; isLeaving: boolean }>();
  // A session can have several rows. Anchor the range to the actual row, in the list where it started.
  const anchor = useRef<HTMLButtonElement | null>(null);
  const picked = openSessions.filter(session => selected.has(session.id));
  if (picked.length !== selected.size) setSelected(new Set(picked.map(session => session.id)));
  const has = (id: string) => isSelected(id, selected, parents);
  const count = openSessions.filter(session => has(session.id)).length;

  function clear() {
    anchor.current = null;
    setSelected(new Set());
    setNotice("");
  }
  useShortcuts("interaction", !pending && (selected.size || notice) ? [{ key: "Escape", editing: true, run: clear }] : []);

  const button: SessionButton = (id, open) => ({
    "data-session": id,
    "aria-pressed": selected.size ? has(id) : undefined,
    onClick(event) {
      const row = event.currentTarget;
      const toggle = isMac ? event.metaKey : event.ctrlKey;
      if (!toggle && !event.shiftKey) {
        clear();
        anchor.current = row;
        open();
        return;
      }
      if (pending) return;
      setNotice("");
      const previous = toggle ? selected : new Set<string>();
      if (event.shiftKey) {
        const rows = Array.from(row.closest(".recent-list, .projects")!.querySelectorAll<HTMLButtonElement>(".discussion:not([inert] *)"));
        const start = anchor.current ? rows.indexOf(anchor.current) : -1;
        const end = rows.indexOf(row);
        if (start >= 0) {
          const next = new Set(previous);
          for (const item of rows.slice(Math.min(start, end), Math.max(start, end) + 1)) next.add(item.dataset["session"]!);
          setSelected(next);
          return;
        }
      }
      const next = toggleSelected(id, previous, parents);
      anchor.current = next.size ? row : null;
      setSelected(next);
    },
  });

  function request() {
    if (pending || stopped || count < 2) return;
    setConfirmation(previous => ({ key: (previous?.key ?? 0) + 1, selected, isLeaving: false }));
  }

  function dismiss() {
    setConfirmation(current => current && { ...current, isLeaving: true });
  }

  async function close({ families, included, runningSessions, runningChildren }: BulkClosePlan) {
    if (pending) return;
    setPending(true);
    closed.beginBulk();
    let anyClosed = false;
    dismiss();
    clear();
    const running = [...runningSessions, ...runningChildren].map(({ title }) => title);
    const failed: string[] = [];
    const isBusy = (id: string) => sessionStatus(useWorkspaceStore.getState()).busy.has(id);
    for (const { session, children } of families) {
      // Work can start after the confirmation. A running session keeps its children.
      if (isBusy(session.id)) {
        running.push(session.title);
        continue;
      }
      const family = { parent: session.id };
      for (const { id, title } of [...children.filter(({ id }) => included.has(id)), session]) {
        const outcome = isBusy(id) ? "running" : await closed.close(id, [], family);
        if (outcome === "closed") anyClosed = true;
        if (outcome === "running") running.push(title);
        if (outcome === "failed") failed.push(title);
      }
    }
    setNotice([
      running.length && `Still running and left open: ${running.join(", ")}.`,
      failed.length && `Could not close ${failed.join(", ")}. Try again.`,
    ].filter(Boolean).join(" "));
    setPending(false);
    closed.endBulk(anyClosed);
  }

  const hasActions = pending || count > 1;
  // Behind the expanded Studio nobody sees the button, and C comments there.
  useShortcuts("interaction", hasActions && !covered ? [{ ...closeKey, disabled: pending || stopped, run: request }] : []);

  // While it closes them, the button keeps the count that it had.
  const actions = hasActions && (
    <div className="selection-actions">
      <Button className="primary close-selected" isWorking={pending} aria-keyshortcuts={ariaKeys(closeKey)} disabled={stopped} onClick={request}>
        <span>Close {count} sessions</span> <kbd aria-hidden>{label(closeKey)}</kbd>
      </Button>
      <button className="clear-selection" aria-label="Clear selection" title="Clear selection" disabled={pending} onClick={clear}><Icon name="close" /></button>
    </div>
  );
  const message = notice && <div role="status" className="close-notice"><span>{notice}</span><button aria-label="Dismiss" onClick={() => setNotice("")}><Icon name="close" /></button></div>;
  const dialog = confirmation && (
    <DialogPresence key={confirmation.key} isLeaving={confirmation.isLeaving} onGone={() => {
      // The button can open the next dialog before this one has faded out.
      setConfirmation(current => current?.key === confirmation.key ? undefined : current);
    }}>
      <BulkCloseDialog selected={confirmation.selected} stopped={stopped} onCancel={dismiss} onConfirm={plan => void close(plan)} />
    </DialogPresence>
  );
  return { button, has, actions, notice: message, dialog };
}
