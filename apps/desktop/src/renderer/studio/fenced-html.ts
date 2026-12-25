/** The HTML blocks of a reply that were closed, in their order. A block that was cut off is left out, because its page would be too. */
export function fencedHtml(text: string): string[] {
  const blocks: string[] = [];
  let open: { mark: string; indent: number; isHtml: boolean; lines: string[] } | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (open) {
      const [, space = "", end] = /^(\s*)(`{3,}|~{3,})\s*$/.exec(line) ?? [];
      // Further in, it belongs to the page, for example in a sample of code.
      if (end?.startsWith(open.mark) && space.length <= open.indent + 3) {
        const html = open.lines.join("\n");
        if (open.isHtml && html.trim() !== "") blocks.push(html);
        open = undefined;
      } else open.lines.push(line.replace(new RegExp(`^ {0,${open.indent}}`), ""));
      continue;
    }
    const [, space, mark, info] = /^(\s*(?:(?:[-*+]|\d{1,9}[.)])\s+)?)(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    if (space === undefined || mark === undefined || info === undefined) continue;
    // With another backtick it is code inside a sentence.
    if (mark.startsWith("`") && info.includes("`")) continue;
    open = { mark, indent: space.length, isHtml: /^html?$/i.test(info.trim().split(/\s/)[0]!), lines: [] };
  }
  return blocks;
}

/** What someone pasted. A whole reply works too, as long as it has a finished HTML block. A page can show such a block itself. */
export function pastedHtml(text: string) {
  const html = /^\s*<[a-z!]/i.test(text) ? text : (fencedHtml(text)[0] ?? text);
  return /<[a-z!]/i.test(html) ? html : undefined;
}
