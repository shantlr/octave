const longestTitle = 500;

/** For the next message, because the session of an agent can show an open request as one that the person declined. Quoted as JSON, so no title can pass for an instruction. */
export function unansweredNote(titles: string[]) {
  if (titles.length === 0) return "";
  return `[Octave context] Nobody answered these requests before your last turn ended: ${JSON.stringify(titles.map((title) => title.slice(0, longestTitle)))}. That is neither a permission nor a denial. If the message below still needs one, first look at what is done already, then request only what is missing.\n\n`;
}
