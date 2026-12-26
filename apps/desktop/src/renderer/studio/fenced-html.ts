import { fencedHtml } from "@octave/contracts";

/** What someone pasted. A whole reply works too, as long as it has a finished HTML block. A page can show such a block itself. */
export function pastedHtml(text: string) {
  const html = /^\s*<[a-z!]/i.test(text) ? text : (fencedHtml(text)[0] ?? text);
  return /<[a-z!]/i.test(html) ? html : undefined;
}
