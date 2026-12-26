import { terminalWidths, type OpenTerminalResult, type TerminalExit } from "@octave/contracts/terminal";
import { useRef, useState } from "react";
import { Icon } from "../controls.tsx";
import { useResizableWidth } from "../resize.ts";
import { TerminalScreen } from "./terminal-screen.tsx";
import "./terminal.css";

/** The conversation stays wide enough to read and write in. The styles keep to the same number. */
const conversationWidth = 320;

export function TerminalIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
      <path d="M2 3h12v10H2zM4.5 6l2 2-2 2M8.5 10h3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** For the header of the discussion. */
export function TerminalButton({ isOpen, disabled = false, onToggle }: { isOpen: boolean; disabled?: boolean; onToggle: () => void }) {
  return (
    <button type="button" className="outline terminal-button" title={`${isOpen ? "Hide" : "Show"} terminal (T)`} aria-keyshortcuts="T" aria-pressed={isOpen} disabled={disabled} onClick={onToggle}>
      <TerminalIcon /> Terminal
    </button>
  );
}

interface TerminalPaneProps {
  discussionId: string;
  initialWidth?: number;
  onWidth?: (width: number) => Promise<unknown>;
  /** True when the person has just asked for it. Going to another discussion must not take the focus from the message. */
  takesFocus: boolean;
  onHide: () => void;
}

/** Stands beside the conversation. Give it the discussion as its key. */
export function TerminalPane({ discussionId, initialWidth = terminalWidths.initial, onWidth = () => Promise.resolve(), takesFocus, onHide }: TerminalPaneProps) {
  const pane = useRef<HTMLElement>(null);
  const { width, dividerProps } = useResizableWidth({
    label: "Resize terminal",
    initial: initialWidth,
    limits: terminalWidths,
    side: "right",
    save: onWidth,
    room: () => pane.current!.offsetWidth + (pane.current!.parentElement!.querySelector<HTMLElement>(".conversation")?.offsetWidth ?? Infinity) - conversationWidth,
  });
  /** Every try is a new screen, and only the first one is not asked for with a button. */
  const [attempt, setAttempt] = useState({ number: 0, restart: false });
  const [result, setResult] = useState<OpenTerminalResult>();
  const [exit, setExit] = useState<TerminalExit>();
  const [isStopping, setIsStopping] = useState(false);

  const openAgain = (restart: boolean) => {
    setResult(undefined);
    setExit(undefined);
    setAttempt(({ number }) => ({ number: number + 1, restart }));
  };
  const stop = async () => {
    setIsStopping(true);
    await window.octaveTerminal.stop(discussionId).catch(() => {});
    setIsStopping(false);
    openAgain(false);
  };

  return (
    <>
      <div className="divider" {...dividerProps} />
      <section ref={pane} className="terminal-pane" aria-label="Terminal" style={{ width }}>
        <header>
          <h2>Terminal</h2>
          <small title={result?.status === "open" ? result.branch : undefined}>{result?.status === "open" && result.branch}</small>
          <button type="button" className="quiet" aria-label="Hide terminal" title="Hide terminal (T outside the terminal)" onClick={onHide}>
            <Icon name="close" />
          </button>
        </header>
        {result?.status === "open" && result.notice && !exit && (
          <p className="terminal-notice" role="status">
            {result.notice}
          </p>
        )}
        {result?.status === "unavailable" ? (
          <div className="terminal-refusal">
            <p role="alert">{result.message}</p>
            {result.canStop && (
              <button type="button" className="outline" disabled={isStopping} onClick={() => void stop()}>
                Stop terminal
              </button>
            )}
            <button type="button" className="outline" disabled={isStopping} onClick={() => openAgain(false)}>
              Check again
            </button>
          </div>
        ) : (
          <TerminalScreen key={attempt.number} discussionId={discussionId} restart={attempt.restart} takesFocus={takesFocus || attempt.number > 0} onOpened={setResult} onEnded={setExit} />
        )}
        {exit && (
          <p className="terminal-end" role="status">
            <span>{exit.reason === "stopped" ? "The terminal was stopped." : exit.code === 0 ? "The shell ended." : `The shell ended with code ${exit.code}.`}</span>
            <button type="button" className="outline" onClick={() => openAgain(true)}>
              New terminal
            </button>
          </p>
        )}
      </section>
    </>
  );
}
