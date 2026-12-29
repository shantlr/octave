import { pathPattern } from "@octave/contracts";

/**
 * A code span, the end of a link or image, or a definition. The first one that starts counts, so links inside code are only examples.
 * Lengths are limited, because the search would otherwise go through all of a long text again at every bracket.
 */
const markup = new RegExp(
  [
    /(?<!`)(?<ticks>`+)(?!`)(?<code>(?:(?!\n[ \t]*\n)[^])*?[^`])\k<ticks>(?!`)/,
    /(?<picture>!\[[^\]\n]{0,1000})?\]\(\s*(?:<(?<quoted>[^>\n]{1,4000})>|(?<plain>(?:[^\s()\\]|\\.|\((?:[^\s()\\]|\\.){0,1000}\)){1,2000}))[^)\n]{0,1000}\)/,
    /^ {0,3}\[[^\]\n]+\]:[ \t]*(?:<(?<quotedDefinition>[^>\n]+)>|(?<definition>\S+))/,
  ].map(({ source }) => source).join("|"),
  "gm",
);
const location = /(?:#L|:)\d+(?:C\d+|:\d+|[-–]L?\d+)?$/i;
const isImage = /\.(?:png|jpe?g|gif|webp|avif|ico|bmp|svg)$/i;

/** Files that are named in a block of code are not shown. */
function withoutBlocks(text: string) {
  let fence = "";
  return text.split("\n").filter((line) => {
    const mark = /^\s*(`{3,}(?=[^`]*$)|~{3,})(.*)$/.exec(line);
    if (!fence) {
      fence = mark?.[1] ?? "";
      return !fence;
    }
    if (mark?.[1]!.startsWith(fence) && !mark[2]!.trim()) fence = "";
    return false;
  }).join("\n");
}

/** The local images that a reply shows. Names them like the window does, which asks for the saved image under the same path. */
export function imageReferences(text: string) {
  const paths = new Set<string>();
  const add = (target: string, isPicture = false) => {
    try {
      const path = decodeURIComponent(target.replace(/^sandbox:(?=\/)|^file:\/\/(?=\/)/, "")).replace(location, "");
      if ((isPicture || isImage.test(path)) && !/^(?:[\w+.-]+:|\/\/|#)/.test(path) && !/[\0\n\r]/.test(path)) paths.add(path);
    } catch { /* A malformed link must not hide the other images. */ }
  };
  const prose = withoutBlocks(text).replace(markup, (...match) => {
    const { code, picture, quoted, plain, quotedDefinition, definition } = match.at(-1) as Record<string, string | undefined>;
    if (code !== undefined) {
      if (!/\s/.test(code)) add(code);
    } else add((quoted ?? plain ?? quotedDefinition ?? definition)!.replace(/\\([!-/:-@[-`{-~])/g, "$1"), picture !== undefined);
    return " ";
  });
  for (const [target] of prose.matchAll(pathPattern)) add(target);
  return paths;
}
