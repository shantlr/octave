const rules = "Use a <style> element for all CSS. No scripts, external files or web fonts.";

/** What the Studio writes into a message. It tells an agent how to answer, and says nothing about what the person wants. */
export const designRequest = {
  one: `Reply with one complete HTML document in a single \`\`\`html block. ${rules}`,
  three: `Show three clearly different directions. Reply with three complete HTML documents, each in its own \`\`\`html block and with its own <title>. ${rules}`,
  keep: " Keep what I did not mention as it is.",
} as const;

/** Comes before the page that a change is about, when the Studio adds it to the message. */
export const designPageIntro = "\n\nThis is the mockup I mean:\n\n";

/** A message with only the words of the person. */
export function withoutDesignRequest(text: string) {
  const { one, three, keep } = designRequest;
  return [one + keep, one, three].reduce((rest, request) => rest.replaceAll(request, ""), text).replace(/\n{3,}/g, "\n\n").trim();
}
