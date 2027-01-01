import type { TerminalPlace, TerminalTab } from "@octave/contracts/terminal";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { Icon } from "../controls.tsx";
import { useShortcuts } from "../ui/keys.ts";
import type { LineTab } from "./line-tabs.ts";
import { closeTab, newShell, orderTabs, restartTab, runCommand, showTab } from "./store.ts";
import { dragTab, giveWay, moveId, restingBoxes, type TabBox } from "./tab-drag.ts";
import { RunMenu } from "./run-menu.tsx";
import { useLineMotion } from "./use-line-motion.ts";
import { Button } from "../ui/button.tsx";

const stateOf = ({ status, code, isEnding }: TerminalTab) => (isEnding ? "stopping" : status === "failed" ? `failed · ${code}` : status === "idle" ? "" : status);

/** A small slip of the hand is still a click. In pixels. */
const slip = 5;
/** Near an edge, the line goes on by itself. In pixels, and in pixels for each frame. */
const edge = { size: 20, speed: 8 };

/** Where a tab was pressed. It becomes a drag once the pointer has moved. */
interface Press {
  row: HTMLElement;
  x: number;
  scrolled: number;
}
interface Drag extends Press {
  ids: string[];
  from: number;
  to: number;
  pointer: number;
  boxes: TabBox[];
  rows: HTMLElement[];
  frame: number;
}

/** Its content keeps its size while the tab itself still widens. */
function fullWidth(row: HTMLElement) {
  const content = document.createRange();
  content.selectNodeContents(row);
  return content.getBoundingClientRect().width;
}

interface TabLineProps {
  place: TerminalPlace;
  repositoryName: string;
  hasSeveral: boolean;
  tabs: readonly TerminalTab[];
  shownId: string | undefined;
  /** The shell that the pane has started for itself. */
  stillId: string | undefined;
}

/** One line for every shell and every command that was run, however many there are. */
export function TabLine({ place, repositoryName, hasSeveral, tabs, shownId, stillId }: TabLineProps) {
  const strip = useRef<HTMLDivElement>(null);
  const press = useRef<Press>(undefined);
  const drag = useRef<Drag>(undefined);
  /** What the line showed when a tab was picked up. A command that ends meanwhile must not disturb the hand. */
  const [frozen, setFrozen] = useState<readonly TerminalTab[]>();
  const { line, isStrayClick } = useLineMotion({ strip, tabs: frozen ?? tabs, shownId, stillId });
  /** Moving an element in the page takes the focus from it. */
  const refocus = useRef<string>(undefined);
  const pickOf = (id: string | undefined) => (id === undefined ? null : (strip.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"] .pick`) ?? null));

  useLayoutEffect(() => {
    const pick = pickOf(refocus.current);
    refocus.current = undefined;
    pick?.focus();
    pick?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [tabs]);

  const end = (isDropped: boolean) => {
    const last = drag.current;
    press.current = undefined;
    drag.current = undefined;
    if (!last) return;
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
    press.current = { row, x: clientX, scrolled: strip.current!.scrollLeft };
  };
  /** Measured only now, because a tab can have closed since the press. One that is closing has no place any more. */
  const begin = (pressed: Press): Drag | undefined => {
    const rows = [...strip.current!.querySelectorAll<HTMLElement>(".tab:not([data-leaving])")];
    const from = rows.indexOf(pressed.row);
    if (from === -1) return undefined;
    return { ...pressed, ids: rows.map(({ dataset }) => dataset["id"]!), from, to: from, pointer: pressed.x, boxes: restingBoxes(rows.map(fullWidth)), rows, frame: 0 };
  };
  const draw = (current: Drag) => {
    const { boxes, from, rows, pointer, x, scrolled } = current;
    const { moved, to } = dragTab(boxes, from, pointer - x + strip.current!.scrollLeft - scrolled);
    current.to = to;
    rows.forEach((row, index) => (row.style.transform = `translateX(${index === from ? moved : giveWay(boxes, from, to, index)}px)`));
  };
  const follow = () => {
    const current = drag.current;
    if (!current || !strip.current) return;
    const { left, right } = strip.current.getBoundingClientRect();
    const step = current.pointer > right - edge.size ? edge.speed : current.pointer < left + edge.size ? -edge.speed : 0;
    if (step !== 0) {
      strip.current.scrollLeft += step;
      draw(current);
    }
    current.frame = requestAnimationFrame(follow);
  };
  const move = (event: PointerEvent) => {
    if (!press.current) return;
    // Let go outside of the window, before it was a drag.
    if (event.buttons === 0) return end(false);
    let current = drag.current;
    if (!current) {
      if (Math.abs(event.clientX - press.current.x) < slip) return;
      current = begin(press.current);
      if (!current) return end(false);
      drag.current = current;
      // The click at the end then belongs to the line, and selects nothing.
      strip.current!.setPointerCapture(event.pointerId);
      setFrozen(tabs);
      current.frame = requestAnimationFrame(follow);
    }
    current.pointer = event.clientX;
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
        {line.map((entry) => (
          <Tab key={entry.tab.id} place={place} {...entry} isHeld={frozen !== undefined && drag.current?.row.dataset["id"] === entry.tab.id} isStrayClick={isStrayClick} />
        ))}
      </div>
      <button type="button" className="quiet new-shell" aria-label="New shell" title="New shell" onClick={() => newShell(place)}>
        <Icon name="plus" />
      </button>
      <RunMenu place={place} repositoryName={repositoryName} hasSeveral={hasSeveral} className="quiet run-button">
        <PlayIcon /> Run <Icon name="down" small />
      </RunMenu>
    </div>
  );
}

function Tab({ place, tab, isShown, isLeaving, isHeld, isStrayClick }: LineTab & { place: TerminalPlace; isHeld: boolean; isStrayClick: (event: MouseEvent) => boolean }) {
  const { id, commandId, name, command, status, programs, port, isEnding } = tab;
  const isRunning = status === "running";
  const isCommand = commandId !== null;
  const about = isCommand ? [command, stateOf(tab)] : ["Your own shell", programs.length > 0 && `running: ${programs.join(", ")}`];
  const address = `http://localhost:${port}`;
  return (
    <div className="tab" data-id={id} data-shown={isShown || undefined} data-held={isHeld || undefined} data-leaving={isLeaving || undefined} inert={isLeaving}>
      <button type="button" className="pick" aria-pressed={isShown} title={about.filter(Boolean).join(" · ")} aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight" onClick={() => showTab(place, id)}>
        {(isRunning || (status !== "idle" && status !== "stopped")) && <i className="dot" data-status={status} role="img" aria-label={stateOf(tab)} />}
        {name}
      </button>
      {isCommand && isRunning && port !== null && (
        <Button type="button" className="port" title={`Open ${address} in your browser`} onClick={() => window.octave.openLink(address)}>
          :{port}
        </Button>
      )}
      {isCommand && isRunning && (
        <Button type="button" className="quiet" aria-label={`Restart ${name}`} title={port === null ? "Restart" : `Restart on port ${port}`} disabled={isEnding} onClick={(event) => !isStrayClick(event) && restartTab(place, tab)}>
          <Icon name="restart" small />
        </Button>
      )}
      {isRunning && (
        <Button type="button" className="quiet" aria-label={`Stop ${name}`} title="Stop" isWorking={isEnding} onClick={(event) => !isStrayClick(event) && window.octaveTerminal.stop(id).catch(() => {})}>
          <StopIcon />
        </Button>
      )}
      {isCommand && !isRunning && (
        <Button type="button" className="quiet" aria-label={`Run ${name}`} title="Run again" onClick={() => runCommand(place, { id: commandId, name })}>
          <PlayIcon />
        </Button>
      )}
      {(!isCommand || !isRunning) && (
        <Button type="button" className="quiet" aria-label={isCommand ? `Remove ${name} from this line` : `Close ${name}`} title={isCommand ? "Remove from this line" : "Close shell"} onClick={() => closeTab(tab)}>
          <Icon name="close" small />
        </Button>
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
