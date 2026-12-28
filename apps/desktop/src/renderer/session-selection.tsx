import { sessionStatus } from "./session-status.ts";
import { useWorkspaceStore } from "./workspace.ts";
import type { Discussion } from "@octave/contracts";
import { useRef, useState, type MouseEvent } from "react";
import { closeSession } from "./session-close.tsx";
import { isMac } from "./shortcuts.ts";
import { useShortcuts } from "./ui/keys.ts";

export type SessionButton = (id: string, open: () => void) => {
  "data-session": string;
  "aria-pressed": boolean | undefined;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
};

export function useSessionSelection(openSessions: Discussion[], stopped: boolean) {
  const [selected, setSelected] = useState(new Set<string>());
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  // A linked session can have several rows. Anchor the range to the actual row.
  const anchor = useRef<HTMLButtonElement | null>(null);
  const sessions = openSessions.filter(session => selected.has(session.id));
  if (sessions.length !== selected.size) setSelected(new Set(sessions.map(session => session.id)));

  function clear() {
    anchor.current = null;
    setSelected(new Set());
    setNotice("");
  }
  useShortcuts("interaction", !pending && (selected.size || notice) ? [{ key: "Escape", editing: true, run: clear }] : []);

  const button: SessionButton = (id, open) => ({
    "data-session": id,
    "aria-pressed": selected.size ? selected.has(id) : undefined,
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
      const next = new Set(toggle ? selected : []);
      if (event.shiftKey) {
        const rows = Array.from(row.closest("nav")!.querySelectorAll<HTMLButtonElement>(".discussion:not([inert] *)"));
        const start = anchor.current ? rows.indexOf(anchor.current) : -1;
        const end = rows.indexOf(row);
        if (start >= 0) {
          for (const item of rows.slice(Math.min(start, end), Math.max(start, end) + 1)) next.add(item.dataset["session"]!);
          setSelected(next);
          return;
        }
      }
      if (next.has(id)) next.delete(id);
      else next.add(id);
      anchor.current = next.size ? row : null;
      setSelected(next);
    },
  });

  async function closeSelected() {
    if (pending || stopped || sessions.length < 2) return;
    setPending(true);
    clear();
    const running: string[] = [];
    const failed: string[] = [];
    for (const { id, title } of sessions) {
      const outcome = sessionStatus(useWorkspaceStore.getState()).busy.has(id) ? "running" : await closeSession(id);
      if (outcome === "running") running.push(title);
      if (outcome === "failed") failed.push(title);
    }
    setNotice([
      running.length && `Still running and left open: ${running.join(", ")}.`,
      failed.length && `Could not close ${failed.join(", ")}. Try again.`,
    ].filter(Boolean).join(" "));
    setPending(false);
  }

  const footer = sessions.length > 1 ? (
    <button className="primary close-selected" disabled={stopped} onClick={closeSelected}>Close {sessions.length} sessions</button>
  ) : notice && <div role="status" className="close-notice">{notice}</div>;
  return { button, footer };
}
