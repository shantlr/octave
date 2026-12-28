import { parseDesignComment, type DesignComment, type NewDesignComment } from "./design-comments.ts";
import type { TweakCommit, TweakPart } from "./design-tweaks.ts";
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

/** Workspace revisions can change in place. Its ID can be kept anywhere, also outside of the discussion. */
export interface FlowStep {
  name: string;
  order: number;
  action: string;
  change: string;
}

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

/** Everything except the markup, which is read for one revision at a time. */
export interface DesignsSnapshot {
  directions: DesignDirection[];
  /** In the order in which they were made. */
  revisions: DesignRevision[];
  approvals: DesignApproval[];
  paneWidth: number;
  /** Parts that were settled with a message. */
  commits?: TweakCommit[];
  /** A workspace revision can be edited in place by many runs. */
  replyDesigns?: { runId: string; revisionId: string; change: "Created" | "Updated" }[];
  invalidStudioPaths?: Record<string, string[]>;
}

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

export type DesignsChange = { type: "design.synced"; designs: DesignsSnapshot } | { type: "design.added"; revision: DesignRevision; /** Only with its first revision. */ direction: DesignDirection | null } | { type: "design.approved"; approval: DesignApproval };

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
  | { type: "design.get"; revisionId: string }
  | { type: "design-comment.save"; comment: NewDesignComment }
  | { type: "design-comment.remove"; discussionId: string; commentId: string }
  | { type: "studio.resize"; width: number }
  /** The same ID again replaces the size, so a repeated command cannot add a second one. */
  | { type: "phone-size.save"; size: PhoneSize }
  | { type: "phone-size.remove"; sizeId: string };

type Added<Reason extends string> = { status: "accepted"; revisionId: string } | { status: "rejected"; reason: Reason };

export interface DesignsResults {
  "design.add": Added<"unknown-discussion" | "unknown-base" | "id-conflict">;
  "design.branch": Added<"unknown-base" | "id-conflict" | "copy-failed">;
  "design.organize": DesignsResults["design.approve"];
  "design.approve": { status: "accepted" } | { status: "rejected"; reason: "unknown-revision" | "id-conflict" };
  "design.set-aside": { status: "accepted" } | { status: "rejected"; reason: "unknown-revision" | "approved" };
  "design.get": { status: "loaded"; design: DesignDocument } | { status: "rejected"; reason: "unknown-revision" };
  "design-comment.save": { status: "accepted" } | { status: "rejected"; reason: "unknown-revision" | "unknown-source" | "already-sent" | "discussion-closed" };
  "design-comment.remove": { status: "accepted" } | { status: "rejected"; reason: "unknown-discussion" };
  "studio.resize": null;
  "phone-size.save": { status: "accepted" } | { status: "rejected"; reason: "name-taken" };
  "phone-size.remove": { status: "accepted" };
}

export interface DesignsBridge {
  add(design: Omit<Extract<DesignsCommand, { type: "design.add" }>, "type">): Promise<DesignsResults["design.add"]>;
  branch(revisionId: string, fromId: string): Promise<DesignsResults["design.branch"]>;
  organize(revisionId: string, operation: string, target: string): Promise<DesignsResults["design.organize"]>;
  approve(approvalId: string, revisionId: string): Promise<DesignsResults["design.approve"]>;
  setAside(revisionId: string, isSetAside: boolean): Promise<DesignsResults["design.set-aside"]>;
  /** The only way to the markup. */
  get(revisionId: string): Promise<DesignsResults["design.get"]>;
  /** The person picks the file in a system dialog. */
  exportHtml(fileName: string, html: string): Promise<{ status: "saved" | "cancelled" | "failed" }>;
  saveComment(comment: NewDesignComment): Promise<DesignsResults["design-comment.save"]>;
  removeComment(discussionId: string, commentId: string): Promise<DesignsResults["design-comment.remove"]>;
  savePaneWidth(width: number): Promise<null>;
  savePhoneSize(size: PhoneSize): Promise<DesignsResults["phone-size.save"]>;
  removePhoneSize(sizeId: string): Promise<DesignsResults["phone-size.remove"]>;
}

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
