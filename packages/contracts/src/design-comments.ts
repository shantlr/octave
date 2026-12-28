import type { CommandReader } from "./ideas.ts";
import { codeFence, readBlocks } from "./sent-blocks.ts";

/** A part of a mockup, as it was when someone pointed at it. */
export interface DesignTarget {
  /** Names from the outside in. The last one is the part itself. */
  trail: string[];
  /** Finds the element from the root of its page. */
  selector: string;
  /** Set when only the words directly in the element are meant. `index` counts such pieces of text from 0. */
  words: { text: string; index: number } | null;
  /** In percent of its size. For pictures, whose parts are no elements. */
  point: { x: number; y: number } | null;
  /** The start of its HTML. */
  snippet: string;
}

/** A note on a part of a mockup. It stays editable until explicitly submitted. */
export interface DesignComment {
  id: string;
  /** Who gets it: the discussion of the mockup, or one of its threads. It can change until the comment is sent. */
  discussionId: string;
  revisionId: string;
  /** The content of a workspace page, which can change in place. `null` for a page that never changes. */
  digest: string | null;
  /** The next three come from the core, and say what the revision was called when the comment was written. */
  label: string;
  title: string;
  /** Below `studio` in the workspace of the discussion. `null` for a page that is no file there. */
  path: string | null;
  target: DesignTarget;
  text: string;
}

/** What a window knows. The core adds what the revision is called. */
export type NewDesignComment = Omit<DesignComment, "label" | "title" | "path">;

export const targetLimits = { trail: 12, name: 80, selector: 2000, words: 400, snippet: 1200 } as const;

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** Undefined when it is not the description of a target. A page can write anything here, so its shape and size are checked before use. */
export function parseTarget(value: unknown): DesignTarget | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { trail, selector, words, point, snippet, ...rest } = value as Record<string, unknown>;
  const { trail: most, name, selector: longest, words: mostWords, snippet: mostHtml } = targetLimits;
  if (Object.keys(rest).length > 0) return undefined;
  const isText = (text: unknown, limit: number): text is string => typeof text === "string" && text.length <= limit && text.trim() !== "" && !text.includes("\0");
  if (!Array.isArray(trail) || trail.length === 0 || trail.length > most || !trail.every((part) => isText(part, name))) return undefined;
  if (!isText(selector, longest) || /[\r\n]/.test(selector) || !isText(snippet, mostHtml)) return undefined;
  const target = { trail: (trail as string[]).map(oneLine), selector: selector.trim(), snippet };
  const parsedWords = parseWords(words, mostWords);
  const parsedPoint = parsePoint(point);
  return parsedWords === undefined || parsedPoint === undefined ? undefined : { ...target, words: parsedWords, point: parsedPoint };
}

function parseWords(value: unknown, limit: number): DesignTarget["words"] | undefined {
  if (value === null) return null;
  const { text, index } = (value ?? {}) as Record<string, unknown>;
  return typeof text === "string" && text.trim() !== "" && text.length <= limit && !text.includes("\0") && Number.isSafeInteger(index) && (index as number) >= 0 ? { text, index: index as number } : undefined;
}

function parsePoint(value: unknown): DesignTarget["point"] | undefined {
  if (value === null) return null;
  const { x, y } = (value ?? {}) as Record<string, unknown>;
  const isPart = (part: unknown): part is number => Number.isInteger(part) && (part as number) >= 0 && (part as number) <= 100;
  return isPart(x) && isPart(y) ? { x, y } : undefined;
}

export function parseDesignComment(value: unknown, read: CommandReader): NewDesignComment {
  const input = read.object(value, "id", "discussionId", "revisionId", "digest", "target", "text");
  const digest = input["digest"];
  const text = read.text(input["text"], "text").trim();
  if (text === "" || (digest !== null && (typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)))) return read.refuse("Invalid comment");
  return {
    id: read.id(input["id"], "id"),
    discussionId: read.id(input["discussionId"], "discussionId"),
    revisionId: read.id(input["revisionId"], "revisionId"),
    digest,
    target: parseTarget(input["target"]) ?? read.refuse("Invalid target"),
    text,
  };
}

/** Whether both are about the same part. A picture can have several, each on its own point. */
export function isSameTarget(one: DesignTarget, other: DesignTarget) {
  return one.selector === other.selector && one.words?.index === other.words?.index && one.words?.text === other.words?.text && one.point?.x === other.point?.x && one.point?.y === other.point?.y;
}

export const targetName = ({ trail }: Pick<DesignTarget, "trail">) => trail.at(-1)!;

/** As the agent gets it. The path and the selector say where to look, and the HTML what to look for. */
export function renderDesignComment({ label, title, path, target, text }: Pick<DesignComment, "label" | "title" | "path" | "target" | "text">) {
  const { trail, selector, words, point, snippet } = target;
  const file = path === null ? "" : ` (./studio/${path}/index.html)`;
  const part = words ? ", only its own text" : point ? `, at ${point.x}% from the left and ${point.y}% from the top` : "";
  const mark = codeFence(selector, 1);
  const fence = codeFence(snippet, 3);
  return `Mockup ${label} “${title}”${file}, element “${trail.join(" › ")}”${part}\nSelector: ${mark} ${selector} ${mark}\n\n${fence}html\n${snippet}\n${fence}\n\n${text}`;
}

/** What a sent message still says about a comment on a mockup. */
export interface SentDesignComment extends Pick<DesignComment, "label" | "title" | "path" | "text"> {
  trail: string;
  selector: string;
  snippet: string;
}

const sentComment = String.raw`Mockup ([A-Z]+\d+) “([^\r\n]*)”(?: \(\./studio/([\w/-]+)/index\.html\))?, element “([^\r\n]*)”(?:, only its own text|, at \d+% from the left and \d+% from the top)?\nSelector: (\x60+) ([^\r\n]+) \5\n\n(\x60{3,})html\n([\s\S]*?)\n\7\n\n`;

/** The counterpart of `readCodeComments`, for the part of a message that stands before the comments on code. */
export function readDesignComments(message: string): { before: string; comments: SentDesignComment[]; text: string } | undefined {
  return readBlocks(message, sentComment, ([, label, title, path, trail, , selector, , snippet], text) => ({ label: label!, title: title!, path: path ?? null, trail: trail!, selector: selector!, snippet: snippet!, text }));
}
