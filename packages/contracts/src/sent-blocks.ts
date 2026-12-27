/** Longer than every run of backticks inside, so the text cannot end it. */
export const codeFence = (text: string, least: number) => "`".repeat(Math.max(least, ...[...text.matchAll(/`+/g)].map(([run]) => run.length + 1)));

/**
 * Reads the comments of one kind back out of a message from `renderMessage`, only to show them. `before` has what stands above the first one, `text` what was typed.
 * Undefined without such a comment. Nothing is ever left out: whatever does not look like one stays part of the words around it.
 */
export function readBlocks<Comment>(message: string, pattern: string, toComment: (match: RegExpExecArray, text: string) => Comment): { before: string; comments: Comment[]; text: string } | undefined {
  const next = new RegExp(`(?<=^|\n\n)${pattern}`, "g");
  const rule = "\n\n---\n\n";
  let match = next.exec(message);
  if (!match) return undefined;
  const before = message.slice(0, match.index).replace(/\n\n$/, "");
  const comments: Comment[] = [];
  while (match) {
    const from = next.lastIndex;
    const following = next.exec(message);
    const typed = message.indexOf(rule, from);
    // Behind the rule are the person's own words, whatever they look like.
    const isLast = !following || (typed !== -1 && typed < following.index);
    const until = isLast ? (typed === -1 ? message.length : typed) : following.index - 2;
    comments.push(toComment(match, message.slice(from, until)));
    if (isLast) return { before, comments, text: typed === -1 ? "" : message.slice(typed + rule.length) };
    match = following;
  }
  return undefined;
}
