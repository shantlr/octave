/** The first paragraph as one line, without the most common signs of Markdown. */
export function plainLine(text: string) {
  const paragraph = text.trim().split(/\n\s*\n/).find((part) => /[\p{L}\p{N}]/u.test(part)) ?? "";
  return paragraph.replace(/^\s*(?:#{1,6}|[-*+]|\d+[.)]|>)\s+/gm, "").replace(/\[([^\]]+)\]\([^)\s]+\)/g, "$1").replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim();
}
