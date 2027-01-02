import { Button } from "./ui/button.tsx";
import type { Discussion } from "@octave/contracts";
import { createContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { closeSession } from "./session-close.tsx";
import { SessionIcon } from "./session-label.tsx";

interface Held {
  family: { parent: string };
  selected: boolean;
  seen: boolean;
  problem?: boolean;
}

export const ClosedRows = createContext<(session: Discussion) => React.ReactNode>(() => null);

async function foldRows(root: HTMLElement) {
  const rows = root.querySelectorAll<HTMLElement>(
    ".session-row:has(> .closed-row), li:not(.session-row) > .closed-row, li:has(> .session-parent > .closed-row) > .sessions li:has(.draft-brief)",
  );
  const animations = Array.from(rows, row => {
    row.inert = true;
    row.style.overflow = "clip";
    return row.animate([{ height: row.offsetHeight + "px", opacity: 1 }, { height: "0px", opacity: 0 }],
      { duration: 190, easing: "cubic-bezier(.23,1,.32,1)", fill: "forwards" });
  });
  await Promise.allSettled(animations.map(animation => animation.finished));
}

export function useClosedRows(sessions: Discussion[], selectedId: string | undefined, onSelect: (id: string) => void, stopped: boolean) {
  const list = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState(new Map<string, Held>());
  const [deadline, setDeadline] = useState(0);
  const [busy, setBusy] = useState(0);
  const [inside, setInside] = useState(false);
  const [focus, setFocus] = useState<string>();
  const restoring = useRef(new Set<string>());

  // The workspace event and the command reply can arrive in either order.
  const visible = sessions.filter(session => !session.focus && (session.closedAt === null || held.has(session.id)));
  let changed: Map<string, Held> | undefined;
  for (const session of visible) {
    const entry = held.get(session.id);
    if (!entry || entry.seen === (session.closedAt !== null)) continue;
    changed ??= new Map(held);
    if (entry.seen) changed.delete(session.id);
    else changed.set(session.id, { ...entry, seen: true });
  }
  if (changed) setHeld(changed);

  async function close(id: string, children: string[] = [], batch?: Held["family"]) {
    const ids = [id, ...children];
    const family = batch ?? { parent: id };
    setBusy(n => n + 1);
    setHeld(previous => {
      const next = new Map(previous);
      for (const key of ids) next.set(key, { family, seen: false, selected: key === selectedId });
      return next;
    });
    const result = await closeSession(id, children);
    setBusy(n => n - 1);
    if (result === "closed") {
      setDeadline(Date.now() + 5000);
      if (!batch) setFocus(id);
    } else {
      setHeld(previous => {
        const next = new Map(previous);
        for (const key of ids) next.delete(key);
        return next;
      });
    }
    return result;
  }

  useLayoutEffect(() => {
    if (!focus || !list.current || document.querySelector("dialog[open]")) return;
    const target = focus === "*" ? ".closed-row button" : `[data-undo="${CSS.escape(focus)}"], .discussion[data-session="${CSS.escape(focus)}"]`;
    const buttons = list.current.querySelectorAll<HTMLButtonElement>(`:is(${target}):not([inert] *)`);
    const button = Array.from(buttons).find(item => item.closest(".closed-row:hover, .session-row:hover")) ?? buttons[0];
    if (!button || held.get(focus)?.seen === false) return;
    button.focus({ preventScroll: true });
    setFocus(undefined);
  });

  useEffect(() => {
    const root = list.current;
    if (!root || inside || busy || !held.size || [...held.values()].some(entry => !entry.seen || entry.problem)) return;
    const timer = window.setTimeout(async () => {
      if (root.matches(":hover, :focus-within")) return;
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
        await foldRows(root);
      }
      setHeld(current => new Map([...current].filter(([id, entry]) => held.get(id) !== entry)));
    }, Math.max(600, deadline - Date.now()));
    return () => clearTimeout(timer);
  }, [inside, busy, held, deadline]);

  function checkInside() {
    setInside(!!list.current?.matches(":hover, :focus-within"));
  }

  async function undo(id: string) {
    // A later close of the same parent must not restore children from an earlier batch.
    const family = held.get(id)?.family;
    const group = [...held].filter(([key, entry]) => key === id || (family?.parent === id && entry.family === family));
    if (group.some(([key]) => restoring.current.has(key))) return;
    for (const [key] of group) restoring.current.add(key);
    setBusy(n => n + 1);
    for (const [key, entry] of group) {
      const result = await window.octave.reopenDiscussion(key).catch(() => undefined);
      if (result?.status === "accepted") {
        if (entry.selected) onSelect(key);
      } else {
        setHeld(previous => new Map(previous).set(key, { ...entry, problem: true }));
      }
      restoring.current.delete(key);
    }
    setBusy(n => n - 1);
    setFocus(id);
  }

  function row({ id, title, closedAt }: Discussion) {
    if (closedAt === null) return null;
    const problem = held.get(id)?.problem;
    return <div className="closed-row">
      <SessionIcon id={id} />
      <span className="title">{title}</span>
      <span role={problem ? "alert" : "status"}>{problem ? "Could not reopen" : "Closed"}</span>
      <Button data-undo={id} disabled={stopped} onClick={() => undo(id)}>Undo</Button>
    </div>;
  }

  function beginBulk() {
    setBusy(n => n + 1);
  }

  function endBulk(anyClosed: boolean) {
    setBusy(n => n - 1);
    if (anyClosed) setFocus("*");
  }

  return { visible, row, close, beginBulk, endBulk, events: {
    ref: list, onMouseEnter: checkInside, onMouseLeave: checkInside,
    onFocus: checkInside, onBlur: () => queueMicrotask(checkInside),
  } };
}
