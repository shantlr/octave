import { documentText, readDocument } from "./brief-document.ts";
import { briefLines, briefSections, emptyBrief, type Brief, type BriefOutline, type BriefRevision } from "./brief.ts";
import type { Implementation } from "./implementations.ts";
import { approvedVersion, isOfOutcome, type OutcomeRecord, type Outcome, type Plan } from "./plan.ts";

const maxTitleLength = 180;
/** References that come with the brief of a plan itself, so nobody keeps them a second time. */
const derivedKinds: readonly string[] = ["design", "outcome", "studio-flow"];

/** One brief of a plan in the form that drafting, reviewing and the file of the agent use. Without an ID, one that nobody has written yet. */
export function briefOf(saved: Brief, id: string | undefined): Brief {
  const { plan, ...rest } = saved;
  const node = plan?.outcomes.find((outcome) => outcome.id === id);
  const empty = Object.fromEntries(briefSections.map((section) => [section, ""])) as Pick<Brief, (typeof briefSections)[number]>;
  const brief = { ...rest, ...empty, artifacts: rest.artifacts.filter(({ kind }) => !derivedKinds.includes(kind)) };
  const read = readDocument(brief, node?.document ?? "") ?? { ...brief, goal: node!.document };
  // One line is one item. The markers belong to the document.
  for (const section of briefSections) if (section !== "goal") read[section] = briefLines(read[section]).join("\n");
  return { ...read, artifacts: [...brief.artifacts, ...(node ? [{ id: node.id, kind: "outcome", label: node.title, revision: null }] : [])] };
}

/** An approval names a version, so none may come twice. */
export const nextVersion = ({ agentVersion, plan }: Pick<Brief, "agentVersion" | "plan">) => Math.max(agentVersion, ...Object.values(plan?.history ?? {}).map(({ version }) => version)) + 1;

/** One that was never used in this discussion. Otherwise an approval of a removed brief would count for the new one. */
export function newOutcomeId(plan: Plan | undefined, revisions: readonly BriefRevision[]) {
  const taken = new Set([...(plan?.outcomes ?? []).map(({ id }) => id), ...revisions.flatMap(({ artifacts }) => artifacts.filter(({ kind }) => kind === "outcome").map(({ id }) => id))]);
  let number = 1;
  while (taken.has(`brief-${number}`)) number += 1;
  return `brief-${number}`;
}

/**
 * Puts one brief back into its discussion. Its identity stays, and every other brief is left alone.
 * `place` is that of a brief that is not in the plan yet.
 */
export function withBrief(saved: Brief, brief: Brief, id: string, place?: Pick<Outcome, "title" | "mockups">): Brief {
  const { excludedDecisionIds, includedNoteIds, agentVersion } = brief;
  const plan: Plan = saved.plan ?? { branch: "main", outcomes: [] };
  const old = plan.outcomes.find((outcome) => outcome.id === id);
  const document = documentText(brief);
  const others = plan.outcomes.filter((outcome) => outcome.id !== id).map((outcome) => outcome.document);
  const evidence = [...brief.evidence, ...saved.evidence.filter((item) => others.some((text) => text.includes(item.text)) && !brief.evidence.some((own) => own.section === item.section && own.text === item.text))];
  const next: Brief = { ...saved, excludedDecisionIds, includedNoteIds, agentVersion, evidence };
  // Without a change, the document stays exactly as it was written.
  if (old ? old.document === document || documentText(briefOf(saved, id)) === document : document === "") return next;
  const isNamed = plan.outcomes.some(({ title }) => title === titleOf(place?.title));
  const record: OutcomeRecord = { ...plan.history?.[id], version: nextVersion(saved), ...(old ? { before: old.document } : isNamed ? { followsGoal: true } : { followsTitle: true }) };
  const title = (record.followsGoal && firstLine(brief.goal)) || (old?.title ?? titleOf(place?.title));
  const outcomes = old ? plan.outcomes.map((outcome) => (outcome === old ? { ...old, title, document } : outcome)) : [...plan.outcomes, { id, title, document, requires: [], mockups: place?.mockups ?? [] }];
  return { ...next, plan: { ...plan, outcomes, history: { ...plan.history, [id]: record }, ...(!old && { current: id }) } };
}

/** Takes a brief back to an earlier approval, which is about to start. What was written since goes on as a brief of its own with `nextId`. */
export function splitAtApproval(saved: Brief & { plan: Plan }, id: string, approval: BriefRevision, nextId: string): Brief {
  const { plan } = saved;
  const node = plan.outcomes.find((outcome) => outcome.id === id)!;
  const { followsTitle: _, followsGoal: __, ...record } = plan.history?.[id] ?? { version: saved.agentVersion };
  const version = approvedVersion(approval);
  const earlier = [...record.earlier ?? [], ...(record.originalRevision ? [record.originalRevision] : [])].filter((revision) => revision !== approval.id);
  const settled: OutcomeRecord = version !== undefined ? { ...record, version } : { version: record.version, originalRevision: approval.id, originalVersion: record.version, ...(earlier.length > 0 && { earlier }) };
  const mockups = [...new Set(approval.artifacts.flatMap((reference) => (reference.kind === "design" ? [reference.id] : [])))];
  const outcomes = plan.outcomes.map((outcome) => (outcome === node ? { ...node, title: titleOf(approval.title), document: documentOf(approval), mockups } : outcome));
  return withBrief({ ...saved, plan: { ...plan, outcomes, history: { ...plan.history, [id]: settled } } }, briefOf(saved, id), nextId, { title: node.title, mockups: node.mockups });
}

/** The first line, cut between words. */
export function firstLine(text: string) {
  const limit = 60;
  const line = text.trim().split("\n")[0]!.replace(/\s+/g, " ").trim();
  if (line.length <= limit) return line;
  const cut = line.slice(0, limit);
  return `${cut.slice(0, cut.lastIndexOf(" ") > limit / 2 ? cut.lastIndexOf(" ") : limit).trimEnd()}…`;
}

const titleOf = (title = "") => title.trim().slice(0, maxTitleLength) || "Brief";

/** The approved text as its brief had it. Designs are references of their own. */
function documentOf({ markdown }: BriefRevision) {
  const body = markdown.replace(/^# .*\n\nProject: .*\n\n/, "").replace(/(^|\n)## Artifacts\n\n[^]*$/, "").replace(/^## Goal\n\n/, "").trim();
  const read = readDocument(emptyBrief, body);
  return read ? documentText(read) : body;
}

interface SingleBrief {
  title: string;
  /** Of this discussion, oldest first. */
  revisions: readonly BriefRevision[];
  /** The approved revisions with an implementation that nobody dropped. */
  launched: ReadonlySet<string>;
  /** Directions whose approved designs joined the single brief by themselves. */
  mockups?: readonly string[];
  /** The last approval has the brief exactly as it is now. */
  isApproved?: boolean;
}

/**
 * The plan of a discussion from before every brief was part of one. Undefined while it has no brief.
 * Each launch ended a brief. Whatever the person approved or wrote after the last one is a draft.
 */
export function planFromBrief(saved: Brief, { title, revisions, launched, mockups = [], isApproved = false }: SingleBrief): Plan | undefined {
  const outcomes: Outcome[] = [];
  const history: Record<string, OutcomeRecord> = {};
  const text = documentText(saved);
  const version = Math.max(1, saved.agentVersion);
  const last = revisions.findLast(({ id }) => launched.has(id));
  const isNew = last ? revisions.at(-1) !== last || !last.markdown.includes(saved.goal.trim()) : text !== "";
  let earlier: string[] = [];
  const records = () => (earlier.length ? { earlier } : {});
  for (const revision of revisions) {
    if (!launched.has(revision.id)) {
      earlier.push(revision.id);
      continue;
    }
    const id = `ready-${revision.number}`;
    const designs = revision.artifacts.flatMap((reference) => (reference.kind === "design" ? [reference.id] : []));
    outcomes.push({ id, title: titleOf(revision.title), document: revision === last && !isNew && text ? text : documentOf(revision), requires: [], mockups: [...new Set(designs)] });
    history[id] = { version, originalRevision: revision.id, ...records() };
    earlier = [];
  }
  let current: string | undefined;
  if (isNew) {
    current = newOutcomeId(undefined, revisions);
    const original = earlier.pop();
    outcomes.push({ id: current, title: titleOf(title), document: text, requires: [], mockups: [...mockups] });
    history[current] = { version, ...(original !== undefined && { originalRevision: original }), ...(original !== undefined && isApproved && { originalVersion: version }), ...records(), followsTitle: true };
  }
  return outcomes.length ? { branch: "main", outcomes, history, ...(current !== undefined && { current }) } : undefined;
}

/** The approved revisions with work that nobody dropped. */
export const launchedRevisions = (implementations: readonly Pick<Implementation, "isDropped" | "scope">[]) => new Set(implementations.flatMap(({ isDropped, scope }) => (!isDropped && scope.type === "brief" ? [scope.revisionId] : [])));

/** What `BriefOutline` keeps of the briefs of one discussion. Undefined while it has none. */
export function outlineOf(brief: Brief | undefined, source: Pick<SingleBrief, "title" | "revisions" | "launched">): BriefOutline | undefined {
  const plan = brief?.plan ?? planFromBrief(brief ?? emptyBrief, source);
  if (!plan) return undefined;
  return { outcomes: plan.outcomes.map(({ id, type, title, requires }) => ({ id, ...(type && { type }), title, requires, revisionIds: source.revisions.filter((revision) => isOfOutcome(plan, id, revision)).map((revision) => revision.id) })) };
}
