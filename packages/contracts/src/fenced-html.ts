/** A block of code in the text of a message. The numbers are those of its first and last line. */
interface CodeBlock {
  html: string;
  first: number;
  last: number;
  isClosed: boolean;
  /** Whether the block itself says that it is HTML. */
  isNamed: boolean;
}

const pageStart = /^\s*<(?:!doctype\s+html|html[\s>])/i;

function codeBlocks(lines: readonly string[]): CodeBlock[] {
  const blocks: CodeBlock[] = [];
  let open: { mark: string; indent: number; isNamed: boolean; first: number; lines: string[] } | undefined;
  const close = (last: number, isClosed: boolean) => {
    if (open) blocks.push({ html: open.lines.join("\n"), first: open.first, last, isClosed, isNamed: open.isNamed });
    open = undefined;
  };
  for (const [index, line] of lines.entries()) {
    if (open) {
      const [, space = "", end] = /^(\s*)(`{3,}|~{3,})\s*$/.exec(line) ?? [];
      // Further in, it belongs to the page, for example in a sample of code.
      if (end?.startsWith(open.mark) && space.length <= open.indent + 3) close(index, true);
      else open.lines.push(line.replace(new RegExp(`^ {0,${open.indent}}`), ""));
      continue;
    }
    const [, space, mark, info] = /^(\s*(?:(?:[-*+]|\d{1,9}[.)])\s+)?)(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    if (space === undefined || mark === undefined || info === undefined) continue;
    // With another backtick it is code inside a sentence.
    if (mark.startsWith("`") && info.includes("`")) continue;
    open = { mark, indent: space.length, isNamed: /^html?$/i.test(info.trim().split(/\s/)[0]!), first: index, lines: [] };
  }
  close(lines.length - 1, false);
  return blocks;
}

/** The HTML blocks of a reply that were closed, in their order. A block that was cut off is left out, because its page would be too. */
export function fencedHtml(text: string): string[] {
  return codeBlocks(text.split(/\r?\n/))
    .filter(({ html, isClosed, isNamed }) => isNamed && isClosed && html.trim() !== "")
    .map(({ html }) => html);
}

/** Stands where markup was. */
export const omittedHtml = "[HTML left out]";

/** The words of a message without its pages: blocks of HTML, also unfinished ones, and whole documents that were pasted without a block. */
export function withoutHtml(text: string) {
  const lines = text.split(/\r?\n/);
  for (const { first, last, html, isNamed } of codeBlocks(lines).reverse()) if (isNamed || pageStart.test(html)) lines.splice(first, last - first + 1, omittedHtml);
  // Only at the start of a line, so a sentence about a tag stays.
  const rest = lines.join("\n").replace(/^[ \t]*<(?:!doctype\s+html|html[\s>])[^]*?<\/html\s*>/gim, omittedHtml).split("\n");
  // A page may leave out its last tag. It then goes on up to the last line with a tag, and what someone wrote below it stays.
  const start = rest.findIndex((line) => /^\s*(?:<!doctype\s+html\b[^>]*>.*|<html(?:\s[^>]*)?>\s*(?:<.*)?)$/i.test(line));
  if (start >= 0) rest.splice(start, rest.findLastIndex((line) => /<\/?[a-z!][^>]*>/i.test(line)) - start + 1, omittedHtml);
  return rest.join("\n");
}
