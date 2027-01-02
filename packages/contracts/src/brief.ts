import { parsePlan, type BriefType, type Plan } from "./plan.ts";
import type { AgentSelection, RunFailure, RunUsage, SelectionProblem } from "./agents.ts";
import { maxExportLength, parseMarkup, type DesignDocument, type DesignRevision } from "./designs.ts";
import type { CommandReader } from "./ideas.ts";
import type { DecisionRecord, Discussion, Project } from "./index.ts";

/** The parts that consist of text. Decisions have records of their own. */
export const briefSections = ["goal", "openQuestions", "acceptanceChecks", "ruledOut", "parked"] as const;
export type BriefSection = (typeof briefSections)[number];

/** Something that a line of the brief is based on. */
export interface BriefReference {
  kind: "message" | "decision" | "note";
  id: string;
}

/** Where one line came from. It counts only for as long as the line is in its section, word for word. */
export interface BriefEvidence {
  section: BriefSection;
  text: string;
  references: BriefReference[];
}

/** A design or another product of the work. */
export interface ArtifactReference {
  /** Frozen workspace content at brief approval. */
  briefType?: "experiment";
  digest?: string;
  title?: string;
  id: string;
  /** Such as `design`. The module that owns the artifact names it. */
  kind: string;
  label: string;
  revision: string | null;
}

/** Names one exact revision of a design. Its direction is what stays the same from one revision to the next. The label, such as A1, never changes either. */
export const designReference = ({ id, directionId }: Pick<DesignRevision, "id" | "directionId">, label: string): ArtifactReference => ({ id: directionId, kind: "design", label, revision: id });

/** Approved pages in handoff order. */
export const briefDesigns = ({ artifacts }: Pick<Brief, "artifacts">) => artifacts.filter(({ kind }) => kind === "design");
export const briefDesign = ({ artifacts }: Pick<Brief, "artifacts">) => artifacts.find(({ kind }) => kind === "design");

/** Takes the place of the design that was there. Other artifacts stay. */
export const withDesign = ({ artifacts }: Pick<Brief, "artifacts">, design: ArtifactReference | null): ArtifactReference[] => [...artifacts.filter(({ kind }) => kind !== "design"), ...(design ? [design] : [])];

/** The parts of a handoff that the user writes. Decisions join by their own status, except the excluded ones. */
export interface Brief {
  plan?: Plan;
  goal: string;
  openQuestions: string;
  acceptanceChecks: string;
  /** Approaches that were dropped. */
  ruledOut: string;
  /** Work that was put off. */
  parked: string;
  excludedDecisionIds: string[];
  /** Notes that an agent may read for a draft. They are not part of the brief themselves. */
  includedNoteIds: string[];
  evidence: BriefEvidence[];
  artifacts: ArtifactReference[];
  /** How often the agent changed the file so far. The core refuses a brief that is based on an older one, so neither side overwrites the other unseen. */
  agentVersion: number;
}

export const emptyBrief: Brief = { goal: "", openQuestions: "", acceptanceChecks: "", ruledOut: "", parked: "", excludedDecisionIds: [], includedNoteIds: [], evidence: [], artifacts: [], agentVersion: 0 };

/** One record as the agent gets it. */
export interface DraftSource extends BriefReference {
  /** How the agent refers to it, such as `m3`. */
  label: string;
  /** Who wrote a message. `null` for decisions and notes. */
  role: "user" | "agent" | "peer" | null;
  text: string;
  /** How much is missing at the beginning of `text`. */
  omittedCharacters: number;
}

/** Everything an agent reads for a draft, and what it does not get. */
export interface DraftInput {
  sources: DraftSource[];
  omitted: {
    /** Older messages that did not fit. */
    messages: number;
    /** Text of those messages, and what was cut from the others. */
    characters: number;
    /** Messages of replies that did not complete. */
    unfinishedMessages: number;
    /** Messages that an excluded decision came from. */
    withheldMessages: number;
  };
}

export interface ProposedItem {
  text: string;
  references: BriefReference[];
}

/** What an agent suggests. Every item has at least one source from its input. The goal has at most one item. */
export type BriefProposal = Record<BriefSection, ProposedItem[]>;

export type DraftStatus = "running" | "stopping" | "completed" | "cancelled" | "failed";

/**
 * `unreadable-reply`: the reply is not a brief. `unsupported-claims`: none of it has a source that exists.
 * `used-tool`: the agent tried something other than an answer. `app-stopped`: Octave ended first, and nothing is sent again.
 */
export type DraftFailure = RunFailure | "unreadable-reply" | "unsupported-claims" | "used-tool" | "disconnected" | "app-stopped";

export type SuggestionChoice = "kept" | "added" | "replaced";

/** One request to an agent. It never changes the brief. Only a choice of the user does. */
export interface BriefDraft {
  id: string;
  discussionId: string;
  status: DraftStatus;
  /** Only set for `failed`. */
  failure: DraftFailure | null;
  researchIncomplete?: boolean;
  agent: AgentSelection;
  effectiveAgent: AgentSelection | null;
  usage: RunUsage | null;
  input: DraftInput;
  /** The sections as they were when it started, to see what changed since. */
  base: Record<BriefSection, string>;
  proposal: BriefProposal | null;
  /** Items without a source that exists. They are not shown as suggestions. */
  droppedItems: number;
  /** Missing while the user has not decided. */
  choices: Partial<Record<BriefSection, SuggestionChoice>>;
  /** ISO time. */
  startedAt: string;
}

/** What was approved, exactly as it was on screen. It never changes. */
export interface BriefRevision {
  id: string;
  discussionId: string;
  /** Counts from 1 in each discussion. */
  number: number;
  title: string;
  markdown: string;
  /** Lines whose source is known. The others are the user's own words. */
  evidence: BriefEvidence[];
  decisions: { decisionId: string; sourceEntryId: string | null }[];
  artifacts: ArtifactReference[];
  /** ISO time. */
  approvedAt: string;
}

/** One change of the text. What an agent writes during a run counts as one, unless the person edits in between. */
export interface BriefUpdate {
  id: string;
  discussionId: string;
  /** The brief of the plan that it changed. Missing for changes of a whole plan from before each brief had its own. */
  briefId?: string;
  /** The run that wrote it. `null` for the person, and for a file that changed outside of a run. */
  runId: string | null;
  author: "agent" | "user";
  /** There was no text before. */
  isFirst: boolean;
  /** ISO time. */
  updatedAt: string;
}

export interface BriefWork {
  /** Oldest first. Their text comes with `brief.changes`. */
  updates: BriefUpdate[];
  /** Of each discussion the latest request, and the latest one with suggestions. A failed request leaves those alone. */
  drafts: BriefDraft[];
  revisions: BriefRevision[];
}

export type BriefChange = { type: "brief.draft-changed"; draft: BriefDraft } | { type: "brief.approved"; revision: BriefRevision }
  /** `brief` is `null` when a window wrote it, because that window can be further ahead by now. */
  | { type: "brief.changed"; update: BriefUpdate; brief: Brief | null }
  /** A change of the plan around the texts, such as a link, a title or its form. */
  | { type: "brief.replaced"; discussionId: string; brief: Brief }
  /** Follows every change of a brief, for windows that do not have the brief itself. `null`: it cannot be read now, so nobody can tell how far it is. */
  | { type: "brief.outlined"; discussionId: string; outline: BriefOutline | null };

/** As much of the briefs of a discussion as it takes to tell how far they are. */
export interface BriefOutline {
  outcomes: { id: string; type?: BriefType; title: string; requires: string[]; /** Its approved revisions. */ revisionIds: string[] }[];
}

/** Why no draft can start. */
export type DraftProblem =
  | { reason: SelectionProblem | "no-agent" }
  /** This agent cannot be started without tools, so it gets nothing. */
  | { reason: "drafting-unsupported" }
  | { reason: "nothing-to-read" }
  /** Decisions and notes are never cut, and these alone are over the limit. */
  | { reason: "too-long"; characters: number; limit: number };

export type BriefCommand =
  /** With a plan, all of it. Without one, `brief` is a single brief as `briefOf` gives it, and every other one stays as it is. */
  | { type: "brief.save"; discussionId: string; brief: Brief }
  /** Gives a brief from before there were plans its place in one, after that failed. */
  | { type: "brief.convert"; discussionId: string }
  /** Shows what an agent would read. Sends nothing. */
  | { type: "brief.inspect"; discussionId: string; selection: AgentSelection | null; excludedDecisionIds: string[]; includedNoteIds: string[] }
  /** Saves the brief as it is on screen, and starts one request. */
  | { type: "brief.draft"; discussionId: string; draftId: string; selection: AgentSelection; brief: Brief }
  | { type: "brief.cancel-draft"; draftId: string }
  /** Saves the brief that the choice led to together with the choice. `null` takes the choice back. */
  | { type: "brief.choose"; draftId: string; section: BriefSection; choice: SuggestionChoice | null; brief: Brief }
  /** `markdown` is what the user sees. It is refused when it is not what the core would write. */
  | { type: "brief.approve"; discussionId: string; revisionId: string; brief: Brief; markdown: string }
  /** An approved brief with the design that it names, whatever was approved since. */
  | { type: "brief.bundle"; revisionId: string }
  /** The page of the design as it was when the brief was approved. */
  | { type: "brief.mockup"; revisionId: string; designId?: string | undefined }
  /** The whole text before and after one change. */
  | { type: "brief.changes"; updateId: string };

/** `design.html` is the page that the Studio exports, never the markup as it was written. The rest comes from the records of the core. */
export interface BriefExportCommand {
  type: "brief.export-folder";
  revisionId: string;
  design: { revisionId: string; html: string } | { revisionId: string; html: string }[] | null;
}

export interface BriefBundle {
  designs?: DesignDocument[];
  brief: BriefRevision;
  design: DesignDocument | null;
}

/** `missing-design`: the brief names a design that cannot be read, or that is not of its discussion. */
type BundleProblem = { status: "rejected"; reason: "unknown-brief" | "missing-design" };

type Result<Reason extends string> = { status: "accepted" } | { status: "rejected"; reason: Reason };

export interface BriefResults {
  /** `out-of-date`: the agent changed the brief since, or it was handed off. */
  "brief.save": Result<"unknown-discussion" | "out-of-date">;
  /** `failed`: the brief is as it was before. */
  "brief.convert": Result<"unknown-discussion" | "failed">;
  "brief.inspect": { status: "loaded"; input: DraftInput; problem: DraftProblem | null } | { status: "rejected"; reason: "unknown-discussion" };
  "brief.draft": { status: "accepted"; duplicate: boolean } | { status: "rejected"; problem: DraftProblem | { reason: "unknown-discussion" | "unknown-design" | "out-of-date" | "draft-active" | "id-conflict" } };
  "brief.cancel-draft": Result<"unknown-draft" | "already-finished">;
  "brief.choose": Result<"unknown-draft" | "not-offered" | "unknown-design" | "out-of-date">;
  "brief.approve": Result<"unknown-discussion" | "open-questions" | "goal-missing" | "out-of-date" | "unknown-design" | "id-conflict">;
  "brief.bundle": { status: "loaded"; bundle: BriefBundle } | BundleProblem;
  /** `html` is as it was written. `isInteractive`: it came from the workspace, so its preview runs scripts. */
  "brief.mockup": { status: "loaded"; html: string; isInteractive: boolean; title?: string } | BundleProblem;
  "brief.changes": { status: "loaded"; before: string; text: string } | { status: "rejected"; reason: "unknown-update" };
  /** `folder` is the name of the new folder. `incomplete`: it could not be written, and what is there could not be removed. */
  "brief.export-folder": { status: "saved" | "incomplete"; folder: string } | { status: "cancelled" | "failed" } | BundleProblem;
}

export interface BriefBridge {
  inspect(discussionId: string, selection: AgentSelection | null, choice: Pick<Brief, "excludedDecisionIds" | "includedNoteIds">): Promise<BriefResults["brief.inspect"]>;
  draft(discussionId: string, draftId: string, selection: AgentSelection, brief: Brief): Promise<BriefResults["brief.draft"]>;
  convert(discussionId: string): Promise<BriefResults["brief.convert"]>;
  cancelDraft(draftId: string): Promise<BriefResults["brief.cancel-draft"]>;
  choose(draftId: string, section: BriefSection, choice: SuggestionChoice | null, brief: Brief): Promise<BriefResults["brief.choose"]>;
  approve(discussionId: string, revisionId: string, brief: Brief, markdown: string): Promise<BriefResults["brief.approve"]>;
  bundle(revisionId: string): Promise<BriefResults["brief.bundle"]>;
  mockup(revisionId: string, designId?: string): Promise<BriefResults["brief.mockup"]>;
  changes(updateId: string): Promise<BriefResults["brief.changes"]>;
  /** The person picks where the new folder goes in a system dialog. */
  exportFolder(revisionId: string, design: BriefExportCommand["design"]): Promise<BriefResults["brief.export-folder"]>;
}

export interface BriefSource {
  discussion: Discussion;
  projects: Project[];
  decisions: DecisionRecord[];
  brief: Brief;
}

/** The decisions that are part of the brief. */
export function includedDecisions({ discussion, decisions, brief }: Pick<BriefSource, "discussion" | "decisions" | "brief">) {
  return decisions.filter(({ id, discussionId, status }) => discussionId === discussion.id && status === "active" && !brief.excludedDecisionIds.includes(id));
}

/** How an export names an artifact. Its IDs are for programs. */
export const artifactLine = ({ id, kind, label, revision }: ArtifactReference) => kind === "studio-flow" ? `- ${label}` : `- ${label} (${kind} ${id}${revision === null ? "" : `, revision ${revision}`})`;

/** The whole export. It takes no messages, drafts or diagnostics, so none of them can end up in a brief. */
export function renderBrief({ discussion, projects, decisions, brief }: BriefSource) {
  const name = (projectId: string) => projects.find(({ id }) => id === projectId)?.name ?? "";
  const linked = discussion.linkedProjectIds.map(name);
  const chosen = includedDecisions({ discussion, decisions, brief });

  const sections = [
    ["Goal", brief.goal.trim()],
    ["Decisions", chosen.map(({ text, rationale }) => [`- ${indent(text)}`, ...(rationale.trim() ? [`  - Why: ${indent(rationale, 4)}`] : [])].join("\n")).join("\n")],
    ["Open questions", list(brief.openQuestions, "- ")],
    ["Acceptance checks", list(brief.acceptanceChecks, "- [ ] ")],
    ["Ruled out", list(brief.ruledOut, "- ")],
    ["Parked for later", list(brief.parked, "- ")],
    ["Artifacts", brief.artifacts.filter(a => a.kind !== "outcome").map(artifactLine).join("\n")],
  ] as const;

  return [
    `# ${brief.artifacts.find(a => a.kind === "outcome")?.label ?? discussion.title}`,
    `Project: ${name(discussion.homeProjectId)}${linked.length > 0 ? `. Also concerns: ${linked.join(", ")}` : ""}`,
    ...sections.filter(([, text]) => text !== "").map(([title, text]) => `## ${title}\n\n${text}`),
  ].join("\n\n") + "\n";
}

export function briefFileName(title: string) {
  const slug = title.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 60).replace(/-$/, "");
  return `${slug || "discussion"}-brief.md`;
}

/** One line is one item. Markers that were typed anyway do not count. */
export function briefLines(text: string) {
  return text
    .split("\n")
    .map((line) => line.trim().replace(/^([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/, ""))
    .filter(Boolean);
}

/** Whether these words are in a section, as a whole line or, in the goal, as a part. */
export function hasBriefText(brief: Brief, section: BriefSection, text: string) {
  return section === "goal" ? brief.goal.includes(text) : briefLines(brief[section]).includes(text);
}

/** Leaves out the evidence of lines that were changed or removed. */
export function currentEvidence(brief: Brief) {
  return brief.evidence.filter(({ section, text }) => hasBriefText(brief, section, text));
}

function list(text: string, marker: string) {
  return briefLines(text)
    .map((line) => marker + line)
    .join("\n");
}

function indent(text: string, by = 2) {
  return text.trim().replaceAll("\n", `\n${" ".repeat(by)}`);
}

const maxReferences = 200;
/** Longer than any message, because a brief holds several texts and all decisions. */
export const maxBriefLength = 2_000_000;

/** Undefined when the command belongs to another part of Octave. */
export function parseBriefCommand(input: Record<string, unknown>, read: CommandReader, readSelection: (value: unknown) => AgentSelection): BriefCommand | BriefExportCommand | undefined {
  const id = (name: string) => read.id(input[name], name);
  switch (input["type"]) {
    case "brief.save":
      read.fields("discussionId", "brief");
      return { type: "brief.save", discussionId: id("discussionId"), brief: parseBrief(input["brief"], read) };
    case "brief.convert":
      read.fields("discussionId");
      return { type: "brief.convert", discussionId: id("discussionId") };
    case "brief.inspect":
      read.fields("discussionId", "selection", "excludedDecisionIds", "includedNoteIds");
      return {
        type: "brief.inspect",
        discussionId: id("discussionId"),
        selection: input["selection"] === null ? null : readSelection(input["selection"]),
        excludedDecisionIds: parseIds(input["excludedDecisionIds"], "excludedDecisionIds", read),
        includedNoteIds: parseIds(input["includedNoteIds"], "includedNoteIds", read),
      };
    case "brief.draft":
      read.fields("discussionId", "draftId", "selection", "brief");
      return { type: "brief.draft", discussionId: id("discussionId"), draftId: id("draftId"), selection: readSelection(input["selection"]), brief: parseBrief(input["brief"], read) };
    case "brief.cancel-draft":
      read.fields("draftId");
      return { type: "brief.cancel-draft", draftId: id("draftId") };
    case "brief.choose": {
      read.fields("draftId", "section", "choice", "brief");
      const { choice } = input;
      if (choice !== null && choice !== "kept" && choice !== "added" && choice !== "replaced") return read.refuse("Invalid choice");
      return { type: "brief.choose", draftId: id("draftId"), section: parseSection(input["section"], read), choice, brief: parseBrief(input["brief"], read) };
    }
    case "brief.approve": {
      read.fields("discussionId", "revisionId", "brief", "markdown");
      return { type: "brief.approve", discussionId: id("discussionId"), revisionId: id("revisionId"), brief: parseBrief(input["brief"], read), markdown: parseMarkdown(input["markdown"], read) };
    }
    case "brief.bundle":
      read.fields("revisionId");
      return { type: "brief.bundle", revisionId: id("revisionId") };
    case "brief.mockup":
      read.fields("revisionId", "designId");
      return { type: "brief.mockup", revisionId: id("revisionId"), ...(input["designId"] !== undefined && { designId: id("designId") }) };
    case "brief.changes":
      read.fields("updateId");
      return { type: "brief.changes", updateId: id("updateId") };
    case "brief.export-folder": {
      read.fields("revisionId", "design");
      if (input["design"] === null) return { type: "brief.export-folder", revisionId: id("revisionId"), design: null };
      const page = (item: unknown) => {
        const design = read.object(item, "revisionId", "html");
        return { revisionId: read.id(design["revisionId"], "revisionId"), html: parseMarkup(design["html"], maxExportLength) ?? read.refuse("Invalid html") };
      };
      const design = Array.isArray(input["design"]) ? parseList(input["design"], "design", maxReferences, read, page) : page(input["design"]);
      return { type: "brief.export-folder", revisionId: id("revisionId"), design };
    }
    default:
      return undefined;
  }
}

/** The text of a whole brief. */
export function parseMarkdown(value: unknown, read: Pick<CommandReader, "refuse">): string {
  return typeof value === "string" && value.length <= maxBriefLength ? value.replaceAll("\0", "") : read.refuse("Invalid Markdown");
}

function parseList<Item>(value: unknown, name: string, limit: number, read: CommandReader, parse: (item: unknown) => Item): Item[] {
  return Array.isArray(value) && value.length <= limit ? value.map(parse) : read.refuse(`Invalid ${name}`);
}

const parseIds = (value: unknown, name: string, read: CommandReader) => [...new Set(parseList(value, name, 1000, read, (item) => read.id(item, name)))];

function parseSection(value: unknown, read: CommandReader): BriefSection {
  return briefSections.find((section) => section === value) ?? read.refuse("Invalid section");
}

function parseReference(value: unknown, read: CommandReader): BriefReference {
  const { kind, id } = read.object(value, "kind", "id");
  if (kind !== "message" && kind !== "decision" && kind !== "note") return read.refuse("Invalid reference");
  return { kind, id: read.id(id, "id") };
}

function parseBrief(value: unknown, read: CommandReader): Brief {
  const input = read.object(value, "plan", ...Object.keys(emptyBrief));
  const text = (section: BriefSection) => read.text(input[section], section);
  return {
    ...(input["plan"] !== undefined && { plan: parsePlan(input["plan"]) }),
    goal: text("goal"),
    openQuestions: text("openQuestions"),
    acceptanceChecks: text("acceptanceChecks"),
    ruledOut: text("ruledOut"),
    parked: text("parked"),
    excludedDecisionIds: parseIds(input["excludedDecisionIds"], "excludedDecisionIds", read),
    includedNoteIds: parseIds(input["includedNoteIds"], "includedNoteIds", read),
    evidence: parseList(input["evidence"], "evidence", 1000, read, (item) => {
      const evidence = read.object(item, "section", "text", "references");
      return { section: parseSection(evidence["section"], read), text: read.text(evidence["text"], "text").trim() || read.refuse("Invalid evidence"), references: parseList(evidence["references"], "references", maxReferences, read, (reference) => parseReference(reference, read)) };
    }),
    artifacts: parseList(input["artifacts"], "artifacts", maxReferences, read, (item) => {
      const { id, kind, label, revision } = read.object(item, "id", "kind", "label", "revision");
      const line = (part: unknown, name: string) => read.text(part, name).replace(/\s+/g, " ").trim() || read.refuse(`Invalid ${name}`);
      return { id: read.id(id, "id"), kind: line(kind, "kind"), label: line(label, "label"), revision: revision === null ? null : read.id(revision, "revision") };
    }),
    agentVersion: typeof input["agentVersion"] === "number" && Number.isSafeInteger(input["agentVersion"]) && input["agentVersion"] >= 0 ? input["agentVersion"] : read.refuse("Invalid agentVersion"),
  };
}
