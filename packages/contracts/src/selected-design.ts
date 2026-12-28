import type { DesignComment } from "./design-comments.ts";
import { codeFence } from "./sent-blocks.ts";

/** The revision that the person looks at in the Studio while writing. `path` is `null` for a page that is no file in the workspace. */
export type SelectedDesign = Pick<DesignComment, "label" | "title" | "path">;

/** How the agent gets a page without a file. It may have it from an earlier message, or the page may not fit into one. */
export type SelectedPage = { html: string } | "sent" | "too-long";

const intro = "Selected in the Studio: mockup";
const pageIntro = "This is its page:";
const notes = { sent: "Its page is in an earlier message.", "too-long": "Its page is too long for a message, so ask for the part that you need." };
const rule = "---\n\n";

/** A page as it stands in a message. The same page always gives the same text. */
export function renderPage(html: string) {
  const fence = codeFence(html, 3);
  return `${fence}html\n${html}\n${fence}`;
}

/** Puts the reference in front of a message from `renderMessage`. */
export function withSelectedDesign({ label, title, path }: SelectedDesign, message: string, page?: SelectedPage) {
  const file = path === null ? "" : ` (./studio/${path}/index.html)`;
  const about = page === undefined ? "" : typeof page === "string" ? `\n${notes[page]}` : `\n\n${pageIntro}\n\n${renderPage(page.html)}`;
  return `${intro} ${label} “${title.replace(/\s+/g, " ")}”${file}${about}\n\n${rule}${message}`;
}

const reference = new RegExp(String.raw`^${intro} ([A-Z]+\d+) “([^\r\n]*)”(?: \(\./studio/([\w/-]+)/index\.html\))?(?:\n(?:${Object.values(notes).join("|")})|\n\n${pageIntro}\n\n(\x60{3,})html\n[^]*?\n\4)?\n\n${rule}`);

/** Reads the reference back out of a message. `message` is what the person sent with it. Undefined for a message without one. */
export function readSelectedDesign(text: string): { design: SelectedDesign; message: string } | undefined {
  const match = reference.exec(text);
  return match ? { design: { label: match[1]!, title: match[2]!, path: match[3] ?? null }, message: text.slice(match[0].length) } : undefined;
}

/** What the person sent, without what the Studio put in front of it. An agent gave the mockup its title and wrote its page. */
export const withoutSelectedDesign = (text: string) => readSelectedDesign(text)?.message ?? text;
