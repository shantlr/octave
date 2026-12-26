import type { Terminal } from "@xterm/headless";
import type { SerializeAddon } from "./serialize-addon.js";

/** Not part of the public types. The version is fixed, and a test fails if a new one has other names. */
interface Internals {
  _core: {
    coreMouseService: { activeEncoding: string };
    coreService: { isCursorHidden: boolean };
    buffer: { scrollTop: number; scrollBottom: number };
  };
}

const encodings: Record<string, string> = { SGR: "\x1b[?1006h", SGR_PIXELS: "\x1b[?1016h" };

/** Text that draws the screen again. Adds what the serializer leaves out, and what programs such as vim depend on. */
export function drawScreen(screen: Terminal, serializer: SerializeAddon, scrollback: number): string {
  const { coreMouseService, coreService, buffer } = (screen as unknown as Internals)._core;
  const { scrollTop: top, scrollBottom: bottom } = buffer;
  // Setting the region moves the cursor, so its place is kept around it.
  const region = top > 0 || bottom < screen.rows - 1 ? `\x1b7\x1b[${top + 1};${bottom + 1}r\x1b8` : "";
  return `${serializer.serialize({ scrollback })}${region}${encodings[coreMouseService.activeEncoding] ?? ""}${coreService.isCursorHidden ? "\x1b[?25l" : ""}`;
}

/** The start of a control sequence at the end of the text: ESC, then a CSI with its numbers, or a string without its end. */
const openSequence = /\x1b(?:[ -/]*|\[[0-?]*[ -/]*|[\]PX^_][^\x07\x1b]*\x1b?)$/;
/** In characters. A longer one is an image or a mistake, and waiting for its end would hold back too much. */
const longestSequence = 4096;

/** What can be drawn now, and what has to wait for more. */
export function splitOpenSequence(text: string): [ready: string, rest: string] {
  const tail = text.slice(-longestSequence);
  const index = openSequence.exec(tail)?.index;
  if (index === undefined) return [text, ""];
  const at = text.length - tail.length + index;
  return [text.slice(0, at), text.slice(at)];
}
