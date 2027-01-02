import { chord, readPress, type Shortcut } from "./ui/resolve.ts";
import type { KeyboardEvent } from "react";

// Decided once, so the key that works is always the key that is shown.
export const isMac = navigator.platform.startsWith("Mac");
export const settingsKey = { key: ",", mod: true };
export const newDiscussion = { key: "n", mod: true };
/** Opens the quick idea. In Ideas it starts the idea in the list. */
export const newIdeaKey = { key: "i", mod: true };
/** The menu of the app handles it, so it also works without a window. */
export const rebuildKey = { key: "r", mod: true, shift: true };
/** Only while the terminal has the keyboard. */
export const clearKey = { key: "k", mod: true };
/** In the menu of a session in the sidebar. */
export const noteKey = { key: "n" };
export const closeKey = { key: "c" };
export const send = { key: "Enter", mod: true };
const modShift = (key: string) => ({ key, mod: true, shift: true });
export const openIdeasKey = modShift("I");
export const pickerKeys = ["M", "L", "E"].map(modShift);
/** The buttons in the header of a conversation. Goal takes the place of Brief. */
export const paneKeys = { brief: modShift("B"), studio: modShift("S"), goal: modShift("G"), memory: modShift("K"), review: modShift("D"), terminal: modShift("T") };
/** In an idea. */
export const attachKey = modShift("A");
/** Expands the Studio and brings the conversation back. The main process reads the same key in the pages of mockups. */
export const expandKey = modShift("F");
/** The buttons at the top of a review, while the focus is in it. There, they come before the picker with the same key. */
export const reviewKeys = { ask: modShift("C"), merge: modShift("M") };
/** Reaches the button of a picker when its shortcut is pressed. A picker that prevents the default does something else than open or close its list, and keeps the focus where it is. */
export const pickerPressed = "octave:picker-pressed";

export function label({ key, mod, shift }: Shortcut) {
  return (isMac ? (shift ? "⇧" : "") + (mod ? "⌘" : "") : (mod ? "Ctrl+" : "") + (shift ? "Shift+" : "")) +
    (key.length === 1 ? key.toUpperCase() : key);
}

export function ariaKeys({ key, mod, shift }: Shortcut) {
  return (mod ? (isMac ? "Meta+" : "Control+") : "") + (shift ? "Shift+" : "") + (key.length === 1 ? key.toUpperCase() : key);
}

export const sendKey = label(send);

/** Finishes what is being written: a message or a comment. While text is being composed, every key belongs to the input method. */
export function isSendShortcut(event: KeyboardEvent) {
  const press = readPress(event.nativeEvent, isMac);
  return !!press && chord(press) === chord(send);
}

export const shortcutHint = (letter: string) => label(modShift(letter));
export const shortcutKeys = (letter: string) => ariaKeys(modShift(letter));
