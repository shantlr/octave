import { maxInput, type TerminalPlace } from "@octave/contracts/terminal";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { clearKey } from "../shortcuts.ts";
import { useShortcuts } from "../ui/keys.ts";
import { linkAddresses } from "./links.ts";
import { rememberSize, shellRefused, useTerminalStore } from "./store.ts";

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
/** How long a screen that fades in waits for its text. A shell that starts slowly then shows at least its cursor. In milliseconds. */
const textPause = 1000;

function hasText({ buffer: { active }, rows }: Terminal) {
  for (let row = 0; row < rows; row += 1) if (active.getLine(active.viewportY + row)?.translateToString(true).trim()) return true;
  return false;
}

interface TerminalScreenProps {
  place: TerminalPlace;
  tabId: string;
  /** The main process does not have it yet, so this starts it. */
  isStarting: boolean;
  /** Another tab, or none, was in front before it. */
  fades: boolean;
}

/** Shows a shell or a command that lives in the main process. Mounting shows it, and unmounting only takes the view away. */
export function TerminalScreen({ place, tabId, isStarting, fades }: TerminalScreenProps) {
  const [isWaiting, setIsWaiting] = useState(fades);
  const element = useRef<HTMLDivElement>(null);
  const screen = useRef<{ terminal: Terminal; viewId: string }>(undefined);
  const getStart = useEffectEvent(() => (isStarting ? place : undefined));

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
    });
    screen.current = { terminal, viewId };
    const unlink = linkAddresses(terminal, (address) => void window.octave.openLink(address).catch(() => {}));
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(element.current!);
    fit.fit();

    let isGone = false;
    let hasAppeared = false;
    const appear = () => {
      if (isGone || hasAppeared) return;
      hasAppeared = true;
      // What was written is drawn in a later frame, and the fade must not begin before it.
      const drawn = terminal.onRender(() => {
        drawn.dispose();
        setIsWaiting(false);
      });
      terminal.refresh(0, terminal.rows - 1);
    };
    const appearWithText = () => {
      if (!isGone && !hasAppeared && hasText(terminal)) appear();
    };
    const patience = setTimeout(appear, textPause);
    const stopListening = bridge.onEvent((event) => {
      if (event.type === "state" || event.viewId !== viewId) return;
      if (event.type === "output") {
        terminal.write(event.data, () => {
          void bridge.reportDrawn(viewId, event.data.length).catch(() => {});
          appearWithText();
        });
      } else {
        // In turn, or what is still waiting to be drawn would appear after it. A screen that is gone would fail in its next frame.
        terminal.write("", () => !isGone && terminal.reset());
        terminal.write(event.data, appearWithText);
      }
    });
    terminal.onData((data) => {
      for (const part of split(data)) void bridge.input(viewId, part).catch(() => {});
    });
    const sizeOf = ({ cols, rows }: Terminal) => ({ cols, rows });
    rememberSize(sizeOf(terminal));
    terminal.onResize((size) => {
      rememberSize(size);
      void bridge.resize(viewId, size).catch(() => {});
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => fit.fit(), resizePause);
    });
    observer.observe(element.current!);

    const reportVisible = () => void bridge.setVisible(viewId, !document.hidden).catch(() => {});
    document.addEventListener("visibilitychange", reportVisible);

    const wanted = getStart();
    const size = sizeOf(terminal);
    const opened = wanted ? bridge.startShell(wanted, tabId, viewId, size) : bridge.show(tabId, viewId, size);
    opened.then(
      (result) => {
        if (wanted && result?.status === "unavailable") shellRefused(wanted, tabId, result.message);
        if (isGone) return;
        // It can have changed while the folder was checked, when there was no shell to tell.
        void bridge.resize(viewId, sizeOf(terminal)).catch(() => {});
        reportVisible();
      },
      () => wanted && shellRefused(wanted, tabId, "The shell did not start. Try again."),
    );
    return () => {
      isGone = true;
      clearTimeout(patience);
      clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener("visibilitychange", reportVisible);
      stopListening();
      unlink();
      void bridge.hide(viewId).catch(() => {});
      terminal.dispose();
      screen.current = undefined;
    };
  }, [tabId]);

  const clear = () => {
    if (!screen.current) return;
    const { terminal, viewId } = screen.current;
    // Somebody who has scrolled up would stay there, and new output would not be followed.
    terminal.scrollToBottom();
    void window.octaveTerminal.clear(viewId).catch(() => {});
  };
  // On other systems, Control belongs to the programs in the terminal, so this never gets the key there.
  useShortcuts(element, [{ ...clearKey, run: clear }]);

  const wantsFocus = useTerminalStore((state) => state.wantsFocus);
  useEffect(() => {
    if (!wantsFocus) return;
    screen.current?.terminal.focus();
    // Strict mode replaces the first screen within the same task.
    queueMicrotask(() => useTerminalStore.setState({ wantsFocus: false }));
  }, [wantsFocus]);

  return <div ref={element} className="terminal-screen" data-waiting={isWaiting || undefined} data-fades={(fades && !isWaiting) || undefined} />;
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
