import type { KeyboardEvent } from "react";

// Decided once, so the key that works is always the key that is shown.
export const isMac = navigator.platform.startsWith("Mac");
export const sendKey = isMac ? "⌘Enter" : "Ctrl+Enter";

/** Finishes what is being written: a message or a comment. While text is being composed, every key belongs to the input method. */
export function isSendShortcut({ key, metaKey, ctrlKey, altKey, shiftKey, nativeEvent }: KeyboardEvent) {
  return key === "Enter" && !nativeEvent.isComposing && !altKey && !shiftKey && metaKey === isMac && ctrlKey === !isMac;
}
