import type { KeyboardEvent } from "react";

// Decided once, so the key that works is always the key that is shown.
export const isMac = navigator.platform.startsWith("Mac");
export const sendKey = isMac ? "⌘Enter" : "Ctrl+Enter";

/** Finishes what is being written: a message or a comment. While text is being composed, every key belongs to the input method. */
export function isSendShortcut({ key, metaKey, ctrlKey, altKey, shiftKey, nativeEvent }: KeyboardEvent) {
  return key === "Enter" && !nativeEvent.isComposing && !altKey && !shiftKey && metaKey === isMac && ctrlKey === !isMac;
}

/** For a button with a letter of its own inside a dialog. */
export const shortcutHint = (letter: string) => (isMac ? "⇧⌘" : "Ctrl+Shift+") + letter;
export const shortcutKeys = (letter: string) => `${isMac ? "Meta" : "Control"}+Shift+${letter}`;

/** Clicks the button in this dialog that shows the pressed shortcut. Says whether there is one. */
export function followShortcut(event: KeyboardEvent<HTMLElement>) {
  if (!event.shiftKey || event.altKey || event.metaKey !== isMac || event.ctrlKey === isMac || !/^[a-z]$/i.test(event.key)) return false;
  const button = event.currentTarget.querySelector<HTMLButtonElement>(`[data-shortcut="${event.key.toUpperCase()}"]`);
  if (!button) return false;
  event.preventDefault();
  if (!event.repeat) {
    button.focus();
    button.click();
  }
  return true;
}
