import { useEffect, useEffectEvent } from "react";

/** Where a letter is text, or belongs to whatever has the focus. The terminal is one of them. */
const typing = "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox'], [role='combobox'], [role='listbox'], .terminal-screen";

export function isShortcut(event: KeyboardEvent, letter: string) {
  if (event.key.toLowerCase() !== letter || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;
  if (event.defaultPrevented || event.isComposing || event.repeat) return false;
  if (event.target instanceof Element && event.target.closest(typing)) return false;
  return document.querySelector("dialog[open]") === null;
}

interface TerminalShortcuts {
  onTerminal: () => void;
  onOpenIn: () => void;
  /** Without an implementation, both letters do nothing. */
  isEnabled: boolean;
}

/** T shows or hides the terminal, and O opens the list of apps. */
export function useTerminalShortcuts({ onTerminal, onOpenIn, isEnabled }: TerminalShortcuts) {
  const press = useEffectEvent((event: KeyboardEvent) => {
    const action = isShortcut(event, "t") ? onTerminal : isShortcut(event, "o") ? onOpenIn : undefined;
    if (!action || !isEnabled) return;
    // Otherwise the letter would also be typed into what gets the focus now.
    event.preventDefault();
    action();
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => press(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);
}
