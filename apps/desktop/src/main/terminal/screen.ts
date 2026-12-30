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

const internals = (screen: Terminal) => (screen as unknown as Internals)._core;

/** Whether only a part of the screen scrolls. */
function isRegion(screen: Terminal) {
  const { scrollTop, scrollBottom } = internals(screen).buffer;
  return scrollTop > 0 || scrollBottom < screen.rows - 1;
}

/** Also moves the cursor, so its place has to be kept around it. */
const setRegion = ({ scrollTop, scrollBottom }: Internals["_core"]["buffer"]) => `\x1b[${scrollTop + 1};${scrollBottom + 1}r`;

export const dropScrollback = "\x1b[3J";

/**
 * Text that removes everything but the line with the cursor, with all rows that it wraps over, and moves that to the
 * top. Nothing for a program in full screen. The program is not asked, so its colors and modes have to stay. Everything
 * that was written has to be on the screen before.
 */
export function clearAroundLine(screen: Terminal): string {
  const { active } = screen.buffer;
  if (active.type === "alternate") return "";
  const { cols, rows } = screen;
  const { baseY, cursorX, cursorY } = active;
  const isWrapped = (row: number) => active.getLine(baseY + row)?.isWrapped === true;
  let first = cursorY;
  while (first > 0 && isWrapped(first)) first -= 1;
  let last = cursorY;
  while (last < rows - 1 && isWrapped(last + 1)) last += 1;
  const below = rows - 1 - last;
  // Scrolling moves the rows as they are. What is pushed over an edge is gone.
  const down = below > 0 ? `\x1b[${below}T` : "";
  const up = first + below > 0 ? `\x1b[${first + below}S` : "";
  const moveTo = (column: number) => `\x1b[${cursorY - first + 1};${column + 1}H`;
  let cursor = moveTo(cursorX);
  if (cursorX === cols) {
    // The row is full, and the next character starts a new one. Only writing the last one again leads there.
    const line = active.getLine(baseY + cursorY)!;
    const column = line.getCell(cols - 1)?.getWidth() === 0 ? cols - 2 : cols - 1;
    cursor = `${moveTo(column)}${line.getCell(column)?.getChars() || " "}`;
  }
  return `${dropScrollback}\x1b[r${down}${up}${isRegion(screen) ? setRegion(internals(screen).buffer) : ""}${cursor}`;
}

/** Text that draws the screen again. Adds what the serializer leaves out, and what programs such as vim depend on. */
export function drawScreen(screen: Terminal, serializer: SerializeAddon, scrollback: number): string {
  const { coreMouseService, coreService, buffer } = internals(screen);
  const region = isRegion(screen) ? `\x1b7${setRegion(buffer)}\x1b8` : "";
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
