import { maxInput, type OpenTerminalResult, type TerminalExit } from "@octave/contracts/terminal";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useEffectEvent, useRef } from "react";
import "./bridge.ts";

const theme: ITheme = {
  background: "#ffffff",
  foreground: "#202139",
  cursor: "#5945b6",
  cursorAccent: "#ffffff",
  selectionBackground: "#d6d0ff",
  scrollbarSliderBackground: "#20213918",
  scrollbarSliderHoverBackground: "#20213930",
  scrollbarSliderActiveBackground: "#20213948",
  black: "#202139",
  red: "#b3261e",
  green: "#1b7343",
  yellow: "#865b00",
  blue: "#2f57c4",
  magenta: "#8b36a8",
  cyan: "#0b6f7d",
  white: "#63677f",
  brightBlack: "#63677f",
  brightRed: "#c9372c",
  brightGreen: "#1f7f4c",
  brightYellow: "#946500",
  brightBlue: "#3b66d9",
  brightMagenta: "#9b45b8",
  brightCyan: "#0d7c8c",
  brightWhite: "#202139",
};

/** The last ones only give the icons that many prompts have, if the person has installed one of them. */
const fonts = 'ui-monospace, Menlo, Consolas, "Symbols Nerd Font Mono", "FiraCode Nerd Font Mono", "JetBrainsMono Nerd Font Mono", "Hack Nerd Font Mono", "MesloLGS NF", monospace';

/** In milliseconds. Many shells write their prompt again for each new size. */
const resizePause = 80;

interface TerminalScreenProps {
  discussionId: string;
  /** Starts a new shell when the last one has ended. */
  restart: boolean;
  takesFocus: boolean;
  onOpened: (result: OpenTerminalResult) => void;
  onEnded: (exit: TerminalExit) => void;
}

/** Shows a shell that lives in the main process. Mounting shows it, and unmounting only takes the view away. */
export function TerminalScreen({ discussionId, restart, takesFocus, onOpened, onEnded }: TerminalScreenProps) {
  const element = useRef<HTMLDivElement>(null);
  const reportOpened = useEffectEvent(onOpened);
  const reportEnded = useEffectEvent(onEnded);
  const startOptions = useEffectEvent(() => ({ restart, takesFocus }));

  useEffect(() => {
    const bridge = window.octaveTerminal;
    const viewId = crypto.randomUUID();
    const terminal = new Terminal({
      theme,
      fontFamily: fonts,
      fontSize: 12.5,
      lineHeight: 1.2,
      scrollback: 5000,
      cursorBlink: true,
      minimumContrastRatio: 4.5,
      // The default asks and then opens a window, which Octave does not allow.
      linkHandler: { activate: () => {} },
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(element.current!);
    fit.fit();
    const options = startOptions();
    if (options.takesFocus) terminal.focus();

    let isGone = false;
    const stopListening = bridge.onEvent((event) => {
      if (event.viewId !== viewId) return;
      if (event.type === "ended") reportEnded(event.exit);
      else if (event.type === "output") terminal.write(event.data, () => void bridge.reportDrawn(viewId, event.data.length).catch(() => {}));
      else {
        // In turn, or what is still waiting to be drawn would appear after it.
        terminal.write("", () => terminal.reset());
        terminal.write(event.data);
      }
    });
    terminal.onData((data) => {
      for (const part of split(data)) void bridge.input(viewId, part).catch(() => {});
    });
    terminal.onResize(({ cols, rows }) => void bridge.resize(viewId, { cols, rows }).catch(() => {}));

    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => fit.fit(), resizePause);
    });
    observer.observe(element.current!);

    const reportVisible = () => void bridge.setVisible(viewId, !document.hidden).catch(() => {});
    document.addEventListener("visibilitychange", reportVisible);

    const { cols, rows } = terminal;
    bridge.open({ discussionId, viewId, restart: options.restart, cols, rows }).then(
      (result) => {
        if (isGone) return;
        reportOpened(result);
        // It can have changed while the checkout was checked, when there was no shell to tell.
        void bridge.resize(viewId, { cols: terminal.cols, rows: terminal.rows }).catch(() => {});
        reportVisible();
      },
      () => !isGone && reportOpened({ status: "unavailable", message: "The terminal did not open. Try again.", canStop: false }),
    );
    return () => {
      isGone = true;
      clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener("visibilitychange", reportVisible);
      stopListening();
      void bridge.hide(viewId).catch(() => {});
      terminal.dispose();
    };
  }, [discussionId]);

  return <div ref={element} className="terminal-screen" />;
}

/** A character outside of the basic range takes two places, and must not be cut in half. */
export function split(data: string, size = maxInput) {
  const parts: string[] = [];
  for (let start = 0; start < data.length; ) {
    let end = Math.min(start + size, data.length);
    if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1]!)) end -= 1;
    parts.push(data.slice(start, end));
    start = end;
  }
  return parts;
}
