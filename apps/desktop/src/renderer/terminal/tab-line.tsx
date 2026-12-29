import type { TerminalPlace, TerminalTab } from "@octave/contracts/terminal";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Icon } from "../controls.tsx";
import { useShortcuts } from "../ui/keys.ts";
import { closeTab, newShell, orderTabs, restartTab, runCommand, showTab } from "./store.ts";
import { dragTab, giveWay, moveId, type TabBox } from "./tab-drag.ts";
import { RunMenu } from "./run-menu.tsx";

const stateOf = ({ status, code, isEnding }: TerminalTab) => (isEnding ? "stopping" : status === "failed" ? `failed · ${code}` : status === "idle" ? "" : status);

/** A small slip of the hand is still a click. In pixels. */
const slip = 5;
/** Near an edge, the line goes on by itself. In pixels, and in pixels for each frame. */
const edge = { size: 20, speed: 8 };

interface Drag {
  ids: string[];
  from: number;
  to: number;
  pointer: number;
  x: number;
  scrolled: number;
  boxes: TabBox[];
  rows: HTMLElement[];
  isMoving: boolean;
  frame: number;
}

interface TabLineProps {
  place: TerminalPlace;
  repositoryName: string;
  hasSeveral: boolean;
  tabs: readonly TerminalTab[];
  shownId: string | undefined;
}

/** One line for every shell and every command that was run, however many there are. */
export function TabLine({ place, repositoryName, hasSeveral, tabs, shownId }: TabLineProps) {
  const strip = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag>(undefined);
  /** What the line showed when a tab was picked up. A command that ends meanwhile must not disturb the hand. */
  const [frozen, setFrozen] = useState<readonly TerminalTab[]>();
  const shown = frozen ?? tabs;
  /** Moving an element in the page takes the focus from it. */
  const refocus = useRef<string>(undefined);
  const pickOf = (id: string | undefined) => (id === undefined ? null : (strip.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"] .pick`) ?? null));

  useLayoutEffect(() => {
    const pick = pickOf(refocus.current);
    refocus.current = undefined;
    pick?.focus();
    pick?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [tabs]);
  useEffect(() => {
    strip.current?.querySelector(".tab[data-shown]")?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [shownId, tabs.length]);

  const end = (isDropped: boolean) => {
    const last = drag.current;
    drag.current = undefined;
    if (!last?.isMoving) return;
    cancelAnimationFrame(last.frame);
    // The others are at their new places already. With their transition, they would jump back and slide there again.
    if (isDropped) strip.current?.removeAttribute("data-dragging");
    for (const row of last.rows) row.style.transform = "";
    if (isDropped && last.to !== last.from) orderTabs(place, moveId(last.ids, last.from, last.to));
    setFrozen(undefined);
  };
  useShortcuts("interaction", frozen ? [{ key: "Escape", run: () => end(false) }] : []);
  useEffect(() => () => cancelAnimationFrame(drag.current?.frame ?? 0), []);

  const pickUp = ({ target, button, pointerType, clientX }: PointerEvent) => {
    const row = (target as Element).closest<HTMLElement>(".tab");
    if (!row || button !== 0 || pointerType === "touch") return;
    const rows = [...strip.current!.querySelectorAll<HTMLElement>(".tab")];
    const from = rows.indexOf(row);
    drag.current = { ids: rows.map(({ dataset }) => dataset["id"]!), from, to: from, pointer: clientX, x: clientX, scrolled: strip.current!.scrollLeft, boxes: rows.map(({ offsetLeft: left, offsetWidth: width }) => ({ left, width })), rows, isMoving: false, frame: 0 };
  };
  const draw = (current: Drag) => {
    const { boxes, from, rows, pointer, x, scrolled } = current;
    const { moved, to } = dragTab(boxes, from, pointer - x + strip.current!.scrollLeft - scrolled);
    current.to = to;
    rows.forEach((row, index) => (row.style.transform = `translateX(${index === from ? moved : giveWay(boxes, from, to, index)}px)`));
  };
  const follow = () => {
    const current = drag.current;
    if (!current?.isMoving || !strip.current) return;
    const { left, right } = strip.current.getBoundingClientRect();
    const step = current.pointer > right - edge.size ? edge.speed : current.pointer < left + edge.size ? -edge.speed : 0;
    if (step !== 0) {
      strip.current.scrollLeft += step;
      draw(current);
    }
    current.frame = requestAnimationFrame(follow);
  };
  const move = (event: PointerEvent) => {
    const current = drag.current;
    if (!current) return;
    // Let go outside of the window, before it was a drag.
    if (event.buttons === 0) return end(false);
    current.pointer = event.clientX;
    if (!current.isMoving) {
      if (Math.abs(event.clientX - current.x) < slip) return;
      current.isMoving = true;
      // The click at the end then belongs to the line, and selects nothing.
      strip.current!.setPointerCapture(event.pointerId);
      setFrozen(shown);
      current.frame = requestAnimationFrame(follow);
    }
    draw(current);
  };
  const step = (event: KeyboardEvent) => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    const id = (event.target as Element).closest<HTMLElement>(".tab")?.dataset["id"];
    if (by === undefined || !event.altKey || event.metaKey || event.ctrlKey || id === undefined) return;
    event.preventDefault();
    const ids = tabs.map((tab) => tab.id);
    const from = ids.indexOf(id);
    if (from + by < 0 || from + by >= ids.length) return;
    refocus.current = id;
    orderTabs(place, moveId(ids, from, from + by));
  };

  return (
    <div className="tab-line">
      <div
        ref={strip}
        className="tab-strip"
        role="group"
        aria-label="Shells and commands"
        data-dragging={frozen ? true : undefined}
        onPointerDown={pickUp}
        onPointerMove={move}
        onPointerUp={() => end(true)}
        onPointerCancel={() => end(false)}
        onLostPointerCapture={() => end(false)}
        onKeyDown={step}
      >
        {shown.map((tab, index) => (
          <Tab key={tab.id} place={place} tab={tab} isShown={tab.id === shownId} isHeld={frozen !== undefined && drag.current?.from === index} />
        ))}
      </div>
      <button type="button" className="quiet new-shell" aria-label="New shell" title="New shell" onClick={() => newShell(place)}>
        <Icon name="plus" />
      </button>
      <RunMenu place={place} repositoryName={repositoryName} hasSeveral={hasSeveral} className="quiet run-button">
        <PlayIcon /> Run <Icon name="down" />
      </RunMenu>
    </div>
  );
}

function Tab({ place, tab, isShown, isHeld }: { place: TerminalPlace; tab: TerminalTab; isShown: boolean; isHeld: boolean }) {
  const { id, commandId, name, command, status, programs, port, isEnding } = tab;
  const isRunning = status === "running";
  const isCommand = commandId !== null;
  const about = isCommand ? [command, stateOf(tab)] : ["Your own shell", programs.length > 0 && `running: ${programs.join(", ")}`];
  const address = `http://localhost:${port}`;
  return (
    <div className="tab" data-id={id} data-shown={isShown || undefined} data-held={isHeld || undefined}>
      <button type="button" className="pick" aria-pressed={isShown} title={about.filter(Boolean).join(" · ")} aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight" onClick={() => showTab(place, id)}>
        {(isRunning || (status !== "idle" && status !== "stopped")) && <i className="dot" data-status={status} role="img" aria-label={stateOf(tab)} />}
        {name}
      </button>
      {isCommand && isRunning && port !== null && (
        <button type="button" className="port" title={`Open ${address} in your browser`} onClick={() => void window.octave.openLink(address)}>
          :{port}
        </button>
      )}
      {isCommand && isRunning && (
        <button type="button" className="quiet" aria-label={`Restart ${name}`} title={port === null ? "Restart" : `Restart on port ${port}`} disabled={isEnding} onClick={() => void restartTab(place, tab)}>
          <RestartIcon />
        </button>
      )}
      {isRunning && (
        <button type="button" className="quiet" aria-label={`Stop ${name}`} title="Stop" disabled={isEnding} onClick={() => void window.octaveTerminal.stop(id).catch(() => {})}>
          <StopIcon />
        </button>
      )}
      {isCommand && !isRunning && (
        <button type="button" className="quiet" aria-label={`Run ${name}`} title="Run again" onClick={() => void runCommand(place, { id: commandId, name })}>
          <PlayIcon />
        </button>
      )}
      {(!isCommand || !isRunning) && (
        <button type="button" className="quiet" aria-label={isCommand ? `Remove ${name} from this line` : `Close ${name}`} title={isCommand ? "Remove from this line" : "Close shell"} onClick={() => void closeTab(tab)}>
          <Icon name="close" />
        </button>
      )}
    </div>
  );
}

const PlayIcon = () => (
  <svg className="play" viewBox="0 0 16 16" width="16" height="16" aria-hidden>
    <path d="M4.5 2.8v10.4L13 8z" fill="currentColor" stroke="currentColor" strokeWidth="1" strokeLinejoin="round" />
  </svg>
);
const StopIcon = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
    <rect x="4" y="4" width="8" height="8" rx="1" fill="currentColor" />
  </svg>
);
const RestartIcon = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
    <path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.2v3h-3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
