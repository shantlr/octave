import type { IBufferCellPosition, ILink, Terminal } from "@xterm/xterm";

/** A dot or a bracket at the end belongs to the sentence around it. */
const address = /https?:\/\/[^\s"'<>`]*[^\s"'<>`.,;:!?)\]}]/gi;
/** The second click of a double click selects a word, and only then it is clear that the first one was no plain click. In milliseconds. */
const doubleClickPause = 250;

export function isWebAddress(text: string) {
  try {
    return ["http:", "https:"].includes(new URL(text).protocol);
  } catch {
    return false;
  }
}

export interface FoundLink {
  text: string;
  /** Both ends belong to it. Columns and lines count from 1. */
  start: IBufferCellPosition;
  end: IBufferCellPosition;
}

/** Finds addresses in one line of output, which can take several rows of the screen. */
export function findLinks({ buffer: { active }, cols }: Pick<Terminal, "buffer" | "cols">, row: number): FoundLink[] {
  let first = row - 1;
  while (first > 0 && active.getLine(first)?.isWrapped) first -= 1;
  let text = "";
  /** The place of each character on the screen. A wide one takes two cells. */
  const places: IBufferCellPosition[] = [];
  for (let y = first; y === first || active.getLine(y)?.isWrapped; y += 1) {
    const line = active.getLine(y);
    if (!line) break;
    for (let x = 0; x < cols; x += 1) {
      const cell = line.getCell(x);
      if (!cell || cell.getWidth() === 0) continue;
      const characters = cell.getChars() || " ";
      for (let index = 0; index < characters.length; index += 1) places.push({ x: x + 1, y: y + 1 });
      text += characters;
    }
  }
  return [...text.matchAll(address)].filter(([found]) => isWebAddress(found)).map(({ 0: found, index }) => ({ text: found, start: places[index]!, end: places[index + found.length - 1]! }));
}

/** Makes addresses in the output open in the browser. */
export function linkAddresses(terminal: Terminal, open: (address: string) => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const activate = ({ detail, button }: MouseEvent, found: string) => {
    clearTimeout(timer);
    // Somebody who selects the text does not want to open it.
    if (button !== 0 || detail > 1 || terminal.hasSelection() || !isWebAddress(found)) return;
    timer = setTimeout(() => !terminal.hasSelection() && open(found), doubleClickPause);
  };
  // What a program calls a link can be something else, so the real address is always there to see.
  const tell = (found: string) => {
    if (terminal.element) terminal.element.title = found;
  };
  const provider = terminal.registerLinkProvider({
    provideLinks: (row, give) => {
      const links = findLinks(terminal, row)
        .filter(({ start, end }) => start.y <= row && end.y >= row)
        .map(({ text, start, end }): ILink => ({ text, range: { start, end }, activate, hover: () => tell(`Open ${text} in your browser`), leave: () => tell("") }));
      give(links.length > 0 ? links : undefined);
    },
  });
  // Links that a program marks itself.
  terminal.options.linkHandler = { activate, hover: (_event, found) => tell(isWebAddress(found) ? `Open ${found} in your browser` : ""), leave: () => tell("") };
  return () => {
    clearTimeout(timer);
    provider.dispose();
  };
}
