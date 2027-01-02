import { parseDesignComment, type DesignComment, type NewDesignComment } from "./design-comments.ts";
import type { TweakCommit, TweakPart } from "./design-tweaks.ts";
import type { NamedChanges, ScreenAbout, StudioMap } from "./design-map.ts";
import type { PageOutline } from "./design-outline.ts";
import type { CommandReader } from "./ideas.ts";

/** Where the markup of a revision came from. It never changes. */
export type DesignSource =
  /** Only in designs from before the agents wrote files. `block` counts the HTML blocks of that message from 0. */
  | { kind: "reply"; entryId: string; block: number }
  | { kind: "paste" }
  /** The same markup as its parent, as the start of another direction. */
  | { kind: "branch" };

/** One line of thought. Its revisions replace each other, and other directions stand beside it. */
export interface DesignDirection {
  id: string;
  discussionId: string;
  /** Counts within the discussion from 0, and gives the letter. */
  position: number;
}

export interface FlowStep {
  name: string;
  order: number;
  action: string;
  change: string;
  /** The folder of the screen that this one branches off from. Missing for the next screen in the order. */
  after?: string;
  /** The action that leads here from there. */
  via?: string;
}

/** Workspace revisions can change in place. Its ID can be kept anywhere, also outside of the discussion. */
export interface DesignRevision {
  flows?: FlowStep[];
  membership?: FlowStep[];
  screen?: string;
  orders?: Record<string, number>;
  trial?: string;
  id: string;
  directionId: string;
  discussionId: string;
  /** Counts within the direction from 1. */
  number: number;
  /** The exact revision it was made from, which can belong to another direction. `null` for a fresh start. */
  parentId: string | null;
  title: string;
  source: DesignSource;
  studio?: { path: string; digest: string };
  /** What the person can adjust in the preview. Missing when there is nothing. */
  tweaks?: TweakPart[];
  about?: ScreenAbout;
  /** What agents told about it since the person last reviewed it, oldest first. */
  named?: NamedChanges[];
  /** Out of consideration for now. It stays where it is, and an approved one never has it. */
  isSetAside?: true;
  /** ISO time. */
  createdAt: string;
}

/** One active approval per screen. The others stay as its history. */
export interface DesignApproval {
  ended?: "removed" | "replaced" | null;
  id: string;
  discussionId: string;
  revisionId: string;
  /** The run it stands behind in the discussion. `null` before the first message. */
  afterRunId: string | null;
  /** ISO time. */
  createdAt: string;
}

/** A revision as the person last saw it. Core keeps that page while the revision goes on. */
export interface ReviewedDesign {
  revisionId: string;
  directionId: string;
  number: number;
  /** `null` for a page that never changes. */
  digest: string | null;
  title: string;
}

/** Everything except the markup, which is read for one revision at a time. */
export interface DesignsSnapshot {
  directions: DesignDirection[];
  /** In the order in which they were made. */
  revisions: DesignRevision[];
  approvals: DesignApproval[];
  paneWidth: number;
  /** What the person chose for the questions of a review. */
  questionPane?: Partial<Record<QuestionPaneSide, number>>;
  /** Parts that were settled with a message. */
  commits?: TweakCommit[];
  /** A workspace revision can be edited in place by many runs. */
  replyDesigns?: { runId: string; revisionId: string; change: "Created" | "Updated" }[];
  invalidStudioPaths?: Record<string, string[]>;
  /** Everything else is new to the person. */
  reviewed?: ReviewedDesign[];
  /** By discussion. */
  maps?: Record<string, StudioMap>;
  /** Questions about screens that were answered with a message, by their words. */
  answered?: { discussionId: string; question: string }[];
}

/** What takes the place of everything that a window has of a discussion. */
export type DiscussionDesigns = Omit<DesignsSnapshot, "paneWidth" | "questionPane">;

/** What a later handoff needs. The letters and numbers in `label` are for people, and `id` is for programs. */
export interface DesignDocument extends DesignRevision {
  label: string;
  /** As it was written, with everything that the preview leaves out. Never run it. */
  html: string;
  /** True for the revision that was approved for its screen. */
  isApproved: boolean;
}

/** Where a new revision goes. */
export type DesignPlace =
  /** The next revision in the direction of `baseId`. */
  | { type: "iterate"; baseId: string }
  /** The first revision of a new direction that comes from `baseId`. */
  | { type: "branch"; baseId: string }
  /** The first revision of a new direction with nothing before it. */
  | { type: "separate" };

export const studioWidths = { min: 280, max: 1600, initial: 620 } as const;
/** Its width counts beside the map, and its height beneath it. */
export const questionPaneSizes = { width: { min: 300, max: 1600, initial: 380 }, height: { min: 170, max: 1600 } } as const;
export type QuestionPaneSide = keyof typeof questionPaneSizes;
export const maxDesignLength = 1_000_000;
/** For every page that Octave shows or exports. Markup can add policies but never lift this one. */
export const designPolicy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; base-uri 'none'; form-action 'none'";
/** Writing a page out again makes it longer, at worst when each character has to be escaped. */
export const maxExportLength = 8 * maxDesignLength;
export const maxDesignTitleLength = 120;

/** A screen that the person named. All projects share them. */
export interface PhoneSize {
  id: string;
  name: string;
  /** In CSS pixels. */
  width: number;
  height: number;
}

export const maxPhoneNameLength = 60;
/** Far above any phone. A page of any size would take all the memory there is. */
export const maxPhoneSide = 10_000;

/** Whether two sizes would look the same in the list. */
export const isSamePhoneName = (one: string, other: string) => one.toLowerCase() === other.toLowerCase();

export type DesignsChange = /** Everything of one discussion. */ { type: "design.synced"; discussionId: string; designs: DiscussionDesigns } | { type: "design.added"; revision: DesignRevision; /** Only with its first revision. */ direction: DesignDirection | null; reviewed: ReviewedDesign } | { type: "design.approved"; approval: DesignApproval };

/** All that are left, newest first. */
export type PhoneSizesChange = { type: "phone-sizes.changed"; sizes: PhoneSize[] };

/** Sent and removed ones leave with `comments.removed`. */
export type DesignCommentChange = { type: "design-comment.changed"; comment: DesignComment };

export type DesignsCommand =
  | { type: "design.add"; revisionId: string; discussionId: string; title: string; html: string; source: Extract<DesignSource, { kind: "paste" }>; place: DesignPlace }
  /** Starts another direction with the markup of `fromId`. */
  | { type: "design.branch"; revisionId: string; fromId: string }
  | { type: "design.organize"; revisionId: string; operation: string; target: string }
  | { type: "design.approve"; approvalId: string; revisionId: string }
  | { type: "design.set-aside"; revisionId: string; isSetAside: boolean }
  /** The person has seen these pages. One that has changed since then stays new. */
  | { type: "design.review"; pages: { revisionId: string; digest: string | null }[] }
  | { type: "design.answer"; discussionId: string; questions: string[] }
  | { type: "design.get"; revisionId: string }
  | { type: "design-comment.save"; comment: NewDesignComment }
  | { type: "design-comment.remove"; discussionId: string; commentId: string }
  | { type: "studio.resize"; width: number }
  | { type: "question-pane.resize"; side: QuestionPaneSide; size: number }
  /** The same ID again replaces the size, so a repeated command cannot add a second one. */
  | { type: "phone-size.save"; size: PhoneSize }
  | { type: "phone-size.remove"; sizeId: string };

type Added<Reason extends string> = { status: "accepted"; revisionId: string } | { status: "rejected"; reason: Reason };

export interface DesignsResults {
  "design.add": Added<"unknown-discussion" | "unknown-base" | "id-conflict">;
  "design.branch": Added<"unknown-base" | "id-conflict" | "copy-failed">;
  "design.organize": DesignsResults["design.approve"];
  "design.approve": { status: "accepted" } | { status: "rejected"; reason: "unknown-revision" | "id-conflict" | /** It proposes nothing. */ "context" };
  "design.set-aside": { status: "accepted" } | { status: "rejected"; reason: "unknown-revision" | "approved" };
  "design.review": { status: "accepted" };
  "design.answer": { status: "accepted" } | { status: "rejected"; reason: "unknown-discussion" };
  "design.get": { status: "loaded"; design: DesignDocument } | { status: "rejected"; reason: "unknown-revision" };
  "design-comment.save": { status: "accepted" } | { status: "rejected"; reason: "unknown-revision" | "unknown-source" | "already-sent" | "discussion-closed" };
  "design-comment.remove": { status: "accepted" } | { status: "rejected"; reason: "unknown-discussion" };
  "studio.resize": null;
  "question-pane.resize": null;
  "phone-size.save": { status: "accepted" } | { status: "rejected"; reason: "name-taken" };
  "phone-size.remove": { status: "accepted" };
}

export interface DesignsBridge {
  add(design: Omit<Extract<DesignsCommand, { type: "design.add" }>, "type">): Promise<DesignsResults["design.add"]>;
  branch(revisionId: string, fromId: string): Promise<DesignsResults["design.branch"]>;
  organize(revisionId: string, operation: string, target: string): Promise<DesignsResults["design.organize"]>;
  approve(approvalId: string, revisionId: string): Promise<DesignsResults["design.approve"]>;
  setAside(revisionId: string, isSetAside: boolean): Promise<DesignsResults["design.set-aside"]>;
  review(pages: { revisionId: string; digest: string | null }[]): Promise<DesignsResults["design.review"]>;
  answer(discussionId: string, questions: string[]): Promise<DesignsResults["design.answer"]>;
  /** A picture of the whole screen at the top of its page. Takes one when there is none yet. */
  picture(wanted: WantedPicture): Promise<PictureResult>;
  /** The only way to the markup. */
  get(revisionId: string): Promise<DesignsResults["design.get"]>;
  /** The person picks the file in a system dialog. */
  exportHtml(fileName: string, html: string): Promise<{ status: "saved" | "cancelled" | "failed" }>;
  saveComment(comment: NewDesignComment): Promise<DesignsResults["design-comment.save"]>;
  removeComment(discussionId: string, commentId: string): Promise<DesignsResults["design-comment.remove"]>;
  savePaneWidth(width: number): Promise<null>;
  saveQuestionPane(side: QuestionPaneSide, size: number): Promise<null>;
  savePhoneSize(size: PhoneSize): Promise<DesignsResults["phone-size.save"]>;
  removePhoneSize(sizeId: string): Promise<DesignsResults["phone-size.remove"]>;
}

/** `digest` can be that of the page as it was last reviewed. */
export interface WantedPicture {
  revisionId: string;
  digest: string | null;
  device: "desktop" | "phone";
  /** Takes one that failed once more. */
  isRetry?: true;
}
export type PictureResult = { status: "ready"; address: string; outline: PageOutline } | { status: "failed" };

/** The size of a screen on the map, in CSS pixels. */
export const screenSizes = { desktop: { width: 1040, height: 660 }, phone: { width: 390, height: 844 } } as const;

/** A, B … Z, AA, AB … */
export function directionLetter(position: number): string {
  const letter = String.fromCharCode(65 + (position % 26));
  return position < 26 ? letter : directionLetter(Math.floor(position / 26) - 1) + letter;
}

/** The newest approval of a discussion. */
export const currentApproval = (approvals: readonly DesignApproval[], discussionId: string) => approvals.findLast((approval) => approval.discussionId === discussionId && !approval.ended);

function parseSource(value: unknown, read: CommandReader): Extract<DesignSource, { kind: "paste" }> {
  const input = read.object(value, "kind");
  if (input["kind"] !== "paste") return read.refuse("Invalid source");
  return { kind: "paste" };
}

function parsePlace(value: unknown, read: CommandReader): DesignPlace {
  const input = read.object(value, "type", "baseId");
  const { type } = input;
  if (type === "iterate" || type === "branch") return { type, baseId: read.id(input["baseId"], "baseId") };
  if (type !== "separate" || Object.keys(input).length > 1) return read.refuse("Invalid place");
  return { type };
}

function parsePhoneSize(value: unknown, read: CommandReader): PhoneSize {
  const input = read.object(value, "id", "name", "width", "height");
  const name = read.text(input["name"], "name").replace(/\s+/g, " ").trim();
  if (name === "" || name.length > maxPhoneNameLength) read.refuse("Invalid name");
  const side = (key: "width" | "height") => {
    const pixels = read.count(input[key], key, 1);
    return pixels > maxPhoneSide ? read.refuse(`Invalid ${key}`) : pixels;
  };
  return { id: read.id(input["id"], "id"), name, width: side("width"), height: side("height") };
}

const parseDigest = (value: unknown, read: CommandReader) => (value === null || (typeof value === "string" && /^[a-f0-9]{64}$/.test(value)) ? value : read.refuse("Invalid digest"));

export function parseWantedPicture(value: unknown, read: CommandReader): WantedPicture {
  const { revisionId, digest, device, isRetry } = read.object(value, "revisionId", "digest", "device", "isRetry");
  if (device !== "desktop" && device !== "phone") return read.refuse("Invalid device");
  return { revisionId: read.id(revisionId, "revisionId"), digest: parseDigest(digest, read), device, ...(isRetry === true && { isRetry }) };
}

/** Undefined when it is not markup of a size that is kept. */
export function parseMarkup(value: unknown, limit = maxDesignLength) {
  if (typeof value !== "string" || value.length > limit) return undefined;
  // SQLite returns text only up to the first NUL character.
  const html = value.replaceAll("\0", "");
  return html.trim() === "" ? undefined : html;
}

/** Whether the policy stands before everything else, as in each page that the Studio writes. Markup as it was written has no way past this by accident. */
export function hasDesignPolicy(html: string) {
  const attributes = `(?: [^\\s=>]+="[^"]*")*`;
  const [start] = new RegExp(`^<!doctype html>\n<html${attributes}><head${attributes}><meta charset="utf-8">`).exec(html) ?? [];
  return start !== undefined && html.startsWith(`<meta http-equiv="Content-Security-Policy" content="${designPolicy}">`, start.length);
}

/** Undefined when the command belongs to another part of Octave. */
export function parseDesignsCommand(input: Record<string, unknown>, read: CommandReader): DesignsCommand | undefined {
  switch (input["type"]) {
    case "design.add": {
      read.fields("revisionId", "discussionId", "title", "html", "source", "place");
      const title = read.text(input["title"], "title").replace(/\s+/g, " ").trim();
      if (title === "" || title.length > maxDesignTitleLength) read.refuse("Invalid title");
      return {
        type: "design.add",
        revisionId: read.id(input["revisionId"], "revisionId"),
        discussionId: read.id(input["discussionId"], "discussionId"),
        title,
        html: parseMarkup(input["html"]) ?? read.refuse("Invalid html"),
        source: parseSource(input["source"], read),
        place: parsePlace(input["place"], read),
      };
    }
    case "design.branch":
      read.fields("revisionId", "fromId");
      return { type: "design.branch", revisionId: read.id(input["revisionId"], "revisionId"), fromId: read.id(input["fromId"], "fromId") };
    case "design.organize":
      read.fields("revisionId", "operation", "target");
      return { type: "design.organize", revisionId: read.id(input["revisionId"], "revisionId"), operation: read.text(input["operation"], "operation"), target: read.text(input["target"], "target") };
    case "design.approve":
      read.fields("approvalId", "revisionId");
      return { type: "design.approve", approvalId: read.id(input["approvalId"], "approvalId"), revisionId: read.id(input["revisionId"], "revisionId") };
    case "design.set-aside":
      read.fields("revisionId", "isSetAside");
      return { type: "design.set-aside", revisionId: read.id(input["revisionId"], "revisionId"), isSetAside: typeof input["isSetAside"] === "boolean" ? input["isSetAside"] : read.refuse("Invalid isSetAside") };
    case "design.review": {
      read.fields("pages");
      const pages = input["pages"];
      if (!Array.isArray(pages) || pages.length > 500) return read.refuse("Invalid pages");
      return { type: "design.review", pages: pages.map((page) => {
        const { revisionId, digest } = read.object(page, "revisionId", "digest");
        return { revisionId: read.id(revisionId, "revisionId"), digest: parseDigest(digest, read) };
      }) };
    }
    case "design.answer": {
      read.fields("discussionId", "questions");
      const questions = input["questions"];
      if (!Array.isArray(questions) || questions.length > 100) return read.refuse("Invalid questions");
      return { type: "design.answer", discussionId: read.id(input["discussionId"], "discussionId"), questions: questions.map((question) => read.text(question, "question")) };
    }
    case "design.get":
      read.fields("revisionId");
      return { type: "design.get", revisionId: read.id(input["revisionId"], "revisionId") };
    case "design-comment.save":
      read.fields("comment");
      return { type: "design-comment.save", comment: parseDesignComment(input["comment"], read) };
    case "design-comment.remove":
      read.fields("discussionId", "commentId");
      return { type: "design-comment.remove", discussionId: read.id(input["discussionId"], "discussionId"), commentId: read.id(input["commentId"], "commentId") };
    case "studio.resize": {
      read.fields("width");
      const width = read.count(input["width"], "width", studioWidths.min);
      if (width > studioWidths.max) read.refuse("Invalid width");
      return { type: "studio.resize", width };
    }
    case "question-pane.resize": {
      read.fields("side", "size");
      const { side } = input;
      if (side !== "width" && side !== "height") return read.refuse("Invalid side");
      const { min, max } = questionPaneSizes[side];
      const size = read.count(input["size"], "size", min);
      if (size > max) read.refuse("Invalid size");
      return { type: "question-pane.resize", side, size };
    }
    case "phone-size.save":
      read.fields("size");
      return { type: "phone-size.save", size: parsePhoneSize(input["size"], read) };
    case "phone-size.remove":
      read.fields("sizeId");
      return { type: "phone-size.remove", sizeId: read.id(input["sizeId"], "sizeId") };
    default:
      return undefined;
  }
}
