const rules = "Use a <style> element for all CSS. No scripts, external files or web fonts.";

/** What the Studio writes into a message. It tells an agent how to answer, and says nothing about what the person wants. */
export const designRequest = {
  /** Where the Studio does not see the files of the agent. The person pastes the page. */
  one: `Reply with one complete HTML document in a single \`\`\`html block. ${rules}`,
  three: `Show three clearly different directions. Reply with three complete HTML documents, each in its own \`\`\`html block and with its own <title>. ${rules}`,
  file: "Create this mockup in ./studio/ using the Studio skill.",
  files: "Create three clearly different directions in ./studio/ using the Studio skill.",
  /** Only in messages from before the selected mockup went along by itself. */
  keep: " Keep what I did not mention as it is.",
} as const;

/** Came before the page that a change was about. Such messages are still in older discussions. */
export const designPageIntro = "\n\nThis is the mockup I mean:\n\n";

/** A message with only the words of the person. */
export function withoutDesignRequest(text: string) {
  const { one, three, file, files, keep } = designRequest;
  return [one + keep, one, three, file + keep, file, files].reduce((rest, request) => rest.replaceAll(request, ""), text).replace(/\n{3,}/g, "\n\n").trim();
}
