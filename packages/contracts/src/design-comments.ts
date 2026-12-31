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
  target: CommentTarget;
  text: string;
}

/** What a window knows. The core adds what the revision is called. */
export type NewDesignComment = Omit<DesignComment, "label" | "title" | "path"> & { previousTarget?: CommentTarget };

/** Page coordinates in CSS pixels, independent of Studio zoom and scroll. */
export interface Drawing {
  width: number;
  height: number;
  points: [number, number][];
  /** Inferred from the visible page at draw time. Never an explicit selection. */
  circled?: DesignTarget[];
}

/** A place on the map of all screens that is on no page. It is kept relative to the corner of the nearest screen, because the space between them changes. */
export interface MapSpot {
  spot: "missing" | "planned" | "step";
  /** What stands there, or what is near. */
  name: string;
  x: number;
  y: number;
}

export type CommentTarget = DesignTarget | { elements: DesignTarget[] } | { drawings: Drawing[] } | MapSpot;
export type CommentMark = DesignTarget | Drawing | MapSpot;
/** A comment from so far away that no part of the page can be meant. */
export const wholeScreen: DesignTarget = { trail: ["Whole screen"], selector: "body", words: null, point: null, snippet: "<body>" };
export const isWholeScreen = (target: CommentTarget) => "selector" in target && target.selector === "body" && target.trail.at(-1) === "Whole screen";
export const maxMarks = 24;
export const maxPoints = 512;

export function marksOf(target: CommentTarget): CommentMark[] {
  return "elements" in target ? target.elements : "drawings" in target ? target.drawings : [target];
}

export function groupMarks(marks: CommentMark[]): CommentTarget | undefined {
  if (!marks.length) return undefined;
  if (marks.length === 1 && "spot" in marks[0]!) return marks[0];
  if (marks.every(mark => "points" in mark)) return { drawings: marks };
  if (marks.every(mark => "selector" in mark)) return marks.length === 1 ? marks[0] : { elements: marks };
  return undefined;
}

function parseGroup(value: unknown): CommentTarget | undefined {
  if (value && typeof value === "object" && "spot" in value) return parseSpot(value);
  if (!value || typeof value !== "object" || Object.keys(value).length !== 1) return parseTarget(value);
  const elements = "elements" in value;
  const items = elements ? value.elements : "drawings" in value ? value.drawings : null;
  if (!Array.isArray(items) || !items.length || items.length > maxMarks) return undefined;
  const marks: CommentMark[] = [];
  for (const item of items) {
    const mark = elements ? parseTarget(item) : parseDrawing(item);
    if (!mark) return undefined;
    marks.push(mark);
  }
  return groupMarks(marks);
}

function parseSpot(value: object): MapSpot | undefined {
  const { spot, name, x, y, ...rest } = value as Record<string, unknown>;
  const isPlace = (place: unknown): place is number => typeof place === "number" && Number.isInteger(place) && Math.abs(place) <= 1e6;
  if (Object.keys(rest).length > 0 || (spot !== "missing" && spot !== "planned" && spot !== "step") || !isPlace(x) || !isPlace(y)) return undefined;
  if (typeof name !== "string" || name.trim() === "" || name.length > 200 || name.includes("\0")) return undefined;
  return { spot, name: oneLine(name), x, y };
}

export function parseCircled(value: unknown): DesignTarget[] | undefined {
  if (!Array.isArray(value) || value.length > 4) return undefined;
  const parts: DesignTarget[] = [];
  for (const item of value) {
    const part = parseTarget(item);
    if (!part) return undefined;
    parts.push(part);
  }
  return parts;
}

function parseDrawing(value: unknown): Drawing | undefined {
  const { width, height, points, circled, ...rest } = (value ?? {}) as Record<string, unknown>;
  const pixel = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && Math.abs(n) <= 1e8;
  if (Object.keys(rest).length || !pixel(width) || !pixel(height) || width <= 0 || height <= 0) return undefined;
  if (!Array.isArray(points) || points.length < 2 || points.length > maxPoints) return undefined;
  for (const p of points) if (!Array.isArray(p) || p.length !== 2 || !pixel(p[0]) || !pixel(p[1])) return undefined;
  if (circled === undefined) return { width, height, points };
  const parts = parseCircled(circled);
  return parts && { width, height, points, circled: parts };
}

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
  const input = read.object(value, "id", "discussionId", "revisionId", "digest", "target", "text", "previousTarget");
  const digest = input["digest"];
  const text = read.text(input["text"], "text").trim();
  if (text === "" || (digest !== null && (typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)))) return read.refuse("Invalid comment");
  return {
    id: read.id(input["id"], "id"),
    discussionId: read.id(input["discussionId"], "discussionId"),
    revisionId: read.id(input["revisionId"], "revisionId"),
    digest,
    ...("previousTarget" in input ? { previousTarget: parseGroup(input["previousTarget"]) ?? read.refuse("Invalid previous target") } : {}),
    target: parseGroup(input["target"]) ?? read.refuse("Invalid target"),
    text,
  };
}

/** Whether both are about the same part. A picture can have several, each on its own point. */
export function isSameTarget(one: DesignTarget, other: DesignTarget) {
  return one.selector === other.selector && one.words?.index === other.words?.index && one.words?.text === other.words?.text && one.point?.x === other.point?.x && one.point?.y === other.point?.y;
}

export const markName = (mark: CommentMark) => "points" in mark ? "Drawing" : "spot" in mark ? mark.name : mark.trail.at(-1)!;
export const targetName = (target: CommentTarget) => marksOf(target).map(markName).join(" + ");
export function targetTrail(target: CommentTarget) {
  return marksOf(target).map(mark => {
    if ("trail" in mark) return mark.trail.join(" › ");
    if ("spot" in mark) return mark.name;
    const xs = mark.points.map(([x]) => x);
    const ys = mark.points.map(([, y]) => y);
    return `Drawing [${Math.min(...xs)},${Math.min(...ys)} to ${Math.max(...xs)},${Math.max(...ys)} px]`;
  }).join(" + ");
}

const spotNotes = {
  missing: "<!-- An empty place on the map of all screens. The mockup above is only the nearest one. The person says what is missing there. -->",
  planned: "<!-- A planned screen from studio/map.json that has no page yet. The mockup above is only the nearest one. -->",
  step: "<!-- The way from one screen to the next, as flows in design.json describe it. The mockup above is where it leads. -->",
};

/** As the agent gets it. The path and the selector say where to look, and the HTML what to look for. */
export function renderDesignComment({ label, title, path, target, text }: Pick<DesignComment, "label" | "title" | "path" | "target" | "text">) {
  const marks = marksOf(target);
  const selector = marks.map(mark => "points" in mark ? "document" : "spot" in mark ? "map" : mark.selector).join(", ");
  const snippet = marks.map(mark => {
    if ("spot" in mark) return spotNotes[mark.spot];
    if ("points" in mark) {
      const stroke = `<!-- Freehand, document coordinates in CSS pixels from top left, viewport ${mark.width}×${mark.height} -->\n<polyline points="${mark.points.join(" ")}" />`;
      const context = mark.circled?.map(part => `<!-- Likely circled: ${part.trail.join(" › ")} | Selector: ${part.selector} -->\n${part.snippet}`);
      return [stroke, ...(context ?? [])].join("\n");
    }
    if (marks.length === 1) return mark.snippet;
    const detail = mark.words ? `text ${mark.words.index}: ${mark.words.text}` : mark.point ? `at ${mark.point.x}%, ${mark.point.y}%` : "";
    return `<!-- ${mark.selector} ${detail} -->\n${mark.snippet}`;
  }).join("\n");
  const { words, point } = "selector" in target ? target : { words: null, point: null };
  const file = path === null ? "" : ` (./studio/${path}/index.html)`;
  const part = words ? ", only its own text" : point ? `, at ${point.x}% from the left and ${point.y}% from the top` : "";
  const mark = codeFence(selector, 1);
  const fence = codeFence(snippet, 3);
  const kind = "spot" in target ? "map" : "drawings" in target ? "freehand" : "elements" in target ? "elements" : "element";
  return `Mockup ${label} “${title}”${file}, ${kind} “${targetTrail(target)}”${part}\nSelector: ${mark} ${selector} ${mark}\n\n${fence}html\n${snippet}\n${fence}\n\n${text}`;
}

/** What a sent message still says about a comment on a mockup. */
export interface SentDesignComment extends Pick<DesignComment, "label" | "title" | "path" | "text"> {
  trail: string;
  selector: string;
  snippet: string;
}

const sentComment = String.raw`Mockup ([A-Z]+\d+) “([^\r\n]*)”(?: \(\./studio/([\w/-]+)/index\.html\))?, (?:elements?|freehand|map) “([^\r\n]*)”(?:, only its own text|, at \d+% from the left and \d+% from the top)?\nSelector: (\x60+) ([^\r\n]+) \5\n\n(\x60{3,})html\n([\s\S]*?)\n\7\n\n`;

/** The counterpart of `readCodeComments`, for the part of a message that stands before the comments on code. */
export function readDesignComments(message: string): { before: string; comments: SentDesignComment[]; text: string } | undefined {
  return readBlocks(message, sentComment, ([, label, title, path, trail, , selector, , snippet], text) => ({ label: label!, title: title!, path: path ?? null, trail: trail!, selector: selector!, snippet: snippet!, text }));
}
