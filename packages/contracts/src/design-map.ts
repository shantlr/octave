import type { FlowStep } from "./designs.ts";

/** Something that an agent changed on a screen. */
export interface ScreenChange {
  /** The `data-label` of what changed, so the person can be shown the place. */
  part: string;
  text: string;
}

/** Nothing is ever chosen for the person, so `preferred` is only advice. */
export interface ScreenQuestion {
  text: string;
  options: string[];
  preferred?: string;
  reason?: string;
}

/** What an agent wants the person to look at on one mockup. Every part of it can be missing. */
export interface ScreenReview {
  /** What the change is about, in a few words. */
  title?: string;
  reason?: string;
  changes: ScreenChange[];
  /** The page was laid out anew, so nobody wants a list of its colors and distances. */
  isRedesign?: true;
  question?: ScreenQuestion;
  ideas: string[];
  /** What speaks for and against this one of several variants. */
  tradeoff?: string;
  /** Why the agent would go on with this variant. */
  recommended?: string;
}

/** What an agent told since the person last looked, one for each reply. */
export interface NamedChanges extends Pick<ScreenReview, "title" | "reason" | "changes" | "isRedesign"> {
  run: string | null;
}

/** What `design.json` says about a screen beyond its title and its flows. */
export interface ScreenAbout {
  /** The name of the screen, which all its variants share. */
  screen?: string;
  /** What the screen is for. */
  purpose?: string;
  device?: "phone";
  /** It only pictures a step of a flow. Nothing on it is proposed, so nobody reviews or approves it. Missing for a design. */
  role?: "context";
  review?: ScreenReview;
}

/** A screen of the feature that has no page yet. */
export interface PlannedScreen {
  /** The folder that its page will get below `studio`. */
  id: string;
  title: string;
  purpose?: string;
  device?: "phone";
  role?: "context";
  flows: FlowStep[];
  question?: ScreenQuestion;
  /** The folder of a page that is described but could not be read. `map.json` never says this. */
  missing?: string;
}

/** `studio/map.json`: what no single mockup can say. */
export interface StudioMap {
  planned: PlannedScreen[];
}

export const mapLimits = { planned: 40, flows: 20, changes: 12, ideas: 2, options: 4, line: 240, text: 600, accounts: 12 } as const;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
/** One line for people. Agents write it, so it is cut and never trusted to be short. */
const line = (value: unknown, limit: number = mapLimits.line) => {
  const text = typeof value === "string" ? value.replace(/[\s\0]+/g, " ").trim() : "";
  return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
};
const list = (value: unknown, limit: number) => (Array.isArray(value) ? value.slice(0, limit) : []);
const optional = <Key extends string>(key: Key, value: string) => (value === "" ? {} : ({ [key]: value } as Record<Key, string>));

/** Undefined when none is left. A screen has one place in each flow, so of two steps in the same flow the first one counts. */
export function parseFlows(value: unknown): FlowStep[] | undefined {
  const steps = new Map<string, FlowStep>();
  for (const step of list(value, mapLimits.flows)) {
    if (!isObject(step) || !Number.isFinite(step["order"])) continue;
    const name = line(step["name"]);
    if (name === "" || steps.has(name)) continue;
    steps.set(name, { name, order: step["order"] as number, action: line(step["action"]), change: line(step["change"]), ...optional("after", folderOf(step["after"])), ...optional("via", line(step["via"])) });
  }
  return steps.size > 0 ? [...steps.values()] : undefined;
}

/** The first folder below `studio`, however the agent wrote it. */
function folderOf(value: unknown) {
  const path = line(value).replace(/^(?:\.\/)?(?:studio\/)?/, "");
  return /^[\w-]+(?:\/[\w-]+)*$/.test(path) ? path.split("/")[0]! : "";
}

function parseQuestion(value: unknown): ScreenQuestion | undefined {
  if (!isObject(value)) return undefined;
  const text = line(value["text"]);
  const options = [...new Set(list(value["options"], mapLimits.options).map((option) => line(option)).filter(Boolean))];
  if (text === "" || options.length < 2) return undefined;
  const preferred = line(value["preferred"]);
  // Advice for something that nobody can choose would only confuse.
  return { text, options, ...(options.includes(preferred) && { preferred, ...optional("reason", line(value["reason"], mapLimits.text)) }) };
}

function parseReview(value: unknown): ScreenReview | undefined {
  if (!isObject(value)) return undefined;
  const changes = list(value["changes"], mapLimits.changes).flatMap((change): ScreenChange[] => {
    if (!isObject(change)) return [];
    const text = line(change["text"]);
    return text === "" ? [] : [{ part: line(change["part"], 80), text }];
  });
  const question = parseQuestion(value["question"]);
  return {
    ...optional("title", line(value["title"])),
    ...optional("reason", line(value["reason"], mapLimits.text)),
    changes,
    ...(value["redesign"] === true && { isRedesign: true as const }),
    ...(question && { question }),
    ideas: list(value["ideas"], mapLimits.ideas).map((idea) => line(idea)).filter(Boolean),
    ...optional("tradeoff", line(value["tradeoff"])),
    ...optional("recommended", line(value["recommended"], mapLimits.text)),
  };
}

/** Whatever is wrong is left out, because a mockup without an explanation is still worth looking at. Undefined when nothing is left. */
export function parseAbout({ screen, purpose, device, role, review }: Record<string, unknown>): ScreenAbout | undefined {
  const isContext = role === "context";
  // There is nothing to decide where nothing changes.
  const read = isContext ? undefined : parseReview(review);
  const about: ScreenAbout = {
    ...optional("screen", line(screen, 120)),
    ...optional("purpose", line(purpose)),
    ...(device === "phone" && { device }),
    ...(isContext && { role: "context" as const }),
    ...(read && { review: read }),
  };
  return Object.keys(about).length > 0 ? about : undefined;
}

/** Undefined when the file is no map at all. */
export function parseMap(value: unknown): StudioMap | undefined {
  if (!isObject(value) || !Array.isArray(value["planned"])) return undefined;
  const planned = new Map<string, PlannedScreen>();
  for (const screen of value["planned"].slice(0, mapLimits.planned) as unknown[]) {
    if (!isObject(screen)) continue;
    const [id, title, flows] = [folderOf(screen["id"]), line(screen["title"], 120), parseFlows(screen["flows"])];
    if (id === "" || title === "" || !flows || planned.has(id)) continue;
    const isContext = screen["role"] === "context";
    const question = isContext ? undefined : parseQuestion(screen["question"]);
    planned.set(id, { id, title, flows, ...optional("purpose", line(screen["purpose"])), ...(screen["device"] === "phone" && { device: "phone" as const }), ...(isContext && { role: "context" as const }), ...(question && { question }) });
  }
  return { planned: [...planned.values()] };
}

/** What was told in one reply takes the place of what the same reply told before. */
export function withAccount(named: readonly NamedChanges[], review: ScreenReview | undefined, run: string | null): NamedChanges[] {
  const before = named.at(-1)?.run === run ? named.slice(0, -1) : named;
  if (!review || (review.changes.length === 0 && !review.title && !review.reason && !review.isRedesign)) return [...named];
  const { title, reason, changes, isRedesign } = review;
  return [...before, { run, changes, ...(title && { title }), ...(reason && { reason }), ...(isRedesign && { isRedesign }) }].slice(-mapLimits.accounts);
}
