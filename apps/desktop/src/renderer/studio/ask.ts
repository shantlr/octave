const rules = "Use a <style> element for all CSS. No scripts, external files or web fonts.";
const one = `Reply with one complete HTML document in a single \`\`\`html block. ${rules}`;

/** What a request adds to the draft. The words of the person come first, because the first line names a new discussion. */
export type Ask = { type: "mockup" } | { type: "directions" } | { type: "changes"; title: string; label: string; /** Without it, the agent knows which page is meant. */ html?: string };

const three = `Show three clearly different directions. Reply with three complete HTML documents, each in its own \`\`\`html block and with its own <title>. ${rules}`;
const keep = " Keep what I did not mention as it is.";
const meant = "\n\nThis is the mockup I mean:\n\n";

const parts: { [Type in Ask["type"]]: (ask: Extract<Ask, { type: Type }>) => { start: string; end: string } } = {
  mockup: () => ({ start: "Mockup of ", end: one }),
  directions: () => ({ start: "Mockups of ", end: three }),
  changes: ({ title, label, html }) => ({
    start: `Change the mockup “${title}” (${label}): `,
    end: `${one}${keep}${html === undefined ? "" : `${meant}${fence(html)}`}`,
  }),
};

/** Longer than any fence in the page itself. */
function fence(html: string) {
  const longest = Math.max(2, ...[...html.matchAll(/`+/g)].map(([marks]) => marks.length));
  const mark = "`".repeat(longest + 1);
  return `${mark}html\n${html}\n${mark}`;
}

/** What the person wrote, without a request that an earlier click put around it. */
function ownWords(draft: string) {
  const [end, at] = [one, three].map((text) => [text, draft.indexOf(`\n\n${text}`)] as const).find(([, index]) => index >= 0) ?? [];
  if (end === undefined || at === undefined) return { start: "", words: draft.trim() === "" ? "" : draft.trimEnd() };
  const start = /^(?:Mockups? of |Change the mockup “.*?” \([A-Z]+\d+\): )/.exec(draft)?.[0] ?? "";
  let after = draft.slice(at + 2 + end.length);
  if (after.startsWith(keep)) after = after.slice(keep.length);
  // The fence is longer than any in the page, so the first one that closes it is the right one.
  if (after.startsWith(meant)) after = after.slice(meant.length).replace(/^(`{3,})html\n[^]*?\n\1(?=\n|$)/, "");
  return { start, words: [draft.slice(start.length, at), after.trim()].filter((part) => part.trim() !== "").join("\n\n") };
}

/** Puts the request around what is written already. It takes the place of an earlier request, because two would contradict each other. `cursor` is where the person goes on. */
export function askInDraft(draft: string, ask: Ask): { text: string; cursor: number } {
  const { start, end } = (parts[ask.type] as (ask: Ask) => { start: string; end: string })(ask);
  const own = ownWords(draft);
  // Words that stand on their own need no beginning, except to say which page is meant.
  const isStarted = ask.type === "changes" || own.start !== "" || own.words === "";
  const words = `${isStarted ? start : ""}${own.words}`;
  return { text: `${words}\n\n${end}`, cursor: words.length };
}
