import { designRequest } from "@octave/contracts";

const { one, three, file, files } = designRequest;

/** What a request adds to the draft. The words of the person come first, because the first line names a new discussion. */
export interface Ask {
  type: "mockup" | "directions";
}

const parts = {
  mockup: { start: "Mockup of ", end: file, asText: one },
  directions: { start: "Mockups of ", end: files, asText: three },
};

/** What the person wrote, without a request that an earlier click put around it. */
function ownWords(draft: string) {
  const [end, at] = [one, three, file, files].map((text) => [text, draft.indexOf(`\n\n${text}`)] as const).find(([, index]) => index >= 0) ?? [];
  if (end === undefined || at === undefined) return { start: "", words: draft.trim() === "" ? "" : draft.trimEnd() };
  const start = /^Mockups? of /.exec(draft)?.[0] ?? "";
  const after = draft.slice(at + 2 + end.length);
  return { start, words: [draft.slice(start.length, at), after.trim()].filter((part) => part.trim() !== "").join("\n\n") };
}

/** Puts the request around what is written already. It takes the place of an earlier request, because two would contradict each other. `cursor` is where the person goes on.
 * `asksForText` is for an agent whose files the Studio does not see. */
export function askInDraft(draft: string, { type }: Ask, asksForText = false): { text: string; cursor: number } {
  const { start, end, asText } = parts[type];
  const own = ownWords(draft);
  // Words that stand on their own need no beginning.
  const words = `${own.start !== "" || own.words === "" ? start : ""}${own.words}`;
  return { text: `${words}\n\n${asksForText ? asText : end}`, cursor: words.length };
}
