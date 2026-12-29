import type { CommandReader } from "./ideas.ts";

/** A named look of a part. Its ID goes onto the page as an attribute, and `set` holds custom properties of CSS. */
export interface TweakAlternative {
  id: string;
  name: string;
  set: Record<string, string | number>;
}

export interface TweakSlider {
  name: string;
  /** The custom property of CSS that it changes. */
  variable: string;
  min: number;
  max: number;
  step: number;
  scale?: number[];
  unit: string;
  value: number;
}

/** A part of a mockup that the person can adjust, as its design.json describes it. */
export interface TweakPart {
  id: string;
  name: string;
  alternatives: TweakAlternative[];
  /** The alternative that the page starts with. `null` without alternatives. */
  selected: string | null;
  sliders: TweakSlider[];
}

/** What the person chose for one part. */
export interface TweakSettings {
  alternative: string | null;
  /** By the variable of the slider. */
  sliders: Record<string, number>;
}

/** The part of a revision that a message settles. It holds for as long as the message does. */
export interface TweakCommit {
  revisionId: string;
  part: string;
  settings: TweakSettings;
}

export type TweakAction = "commit" | "rethink";

export const tweakLimits = { parts: 16, alternatives: 9, sliders: 6, set: 40, name: 40, value: 300 } as const;

const idPattern = /^[a-z][a-z0-9-]{0,39}$/;
const variablePattern = /^--[a-zA-Z][\w-]{0,59}$/;
const units = ["", "px", "em", "rem", "%", "deg", "ms", "s", "vw", "vh", "fr"];
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const areUnique = (values: string[]) => new Set(values).size === values.length;

/** Agents sometimes leave a name out. Its ID says enough then, and the person keeps the palette. */
function readName(value: unknown, id: unknown) {
  if (value === undefined && typeof id === "string") {
    const words = id.replace(/^--/, "").replaceAll("-", " ");
    value = (words.charAt(0).toUpperCase() + words.slice(1)).slice(0, tweakLimits.name);
  }
  // Names stand in one line of a message, between quotes.
  const name = typeof value === "string" ? value.replace(/[\s\0]+/g, " ").trim() : "";
  return name !== "" && name.length <= tweakLimits.name ? name : undefined;
}

/** Each item read, or undefined when one of them is wrong. */
function readAll<Item>(value: unknown, limit: number, read: (item: Record<string, unknown>) => Item | undefined): Item[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > limit) return undefined;
  const items = value.map((item) => (isObject(item) ? read(item) : undefined));
  return items.every((item) => item !== undefined) ? (items as Item[]) : undefined;
}

function readSlider({ name: givenName, variable, min, max, step, scale, unit = "", value }: Record<string, unknown>): TweakSlider | undefined {
  const name = readName(givenName, variable);
  if (!name || typeof variable !== "string" || !variablePattern.test(variable) || typeof unit !== "string" || !units.includes(unit)) return undefined;
  if (!isNumber(value)) return undefined;
  if (scale !== undefined) {
    if (!Array.isArray(scale) || scale.length < 2 || scale.length > 32 || !scale.every(isNumber)) return undefined;
    if (!scale.includes(value) || scale.some((size, index) => index > 0 && size <= scale[index - 1]!)) return undefined;
    return { name, variable, min: scale[0]!, max: scale.at(-1)!, step: 1, unit, value, scale };
  }
  if (step === undefined) step = ["em", "rem", "fr", "s"].includes(unit) || (unit === "" && isNumber(min) && isNumber(max) && max - min <= 1) ? 0.01 : 1;
  if (!isNumber(min) || !isNumber(max) || !isNumber(step) || min >= max || step <= 0 || value < min || value > max) return undefined;
  return { name, variable, min, max, step, unit, value };
}

function readAlternative({ id, name: givenName, set = {} }: Record<string, unknown>, sliders: TweakSlider[]): TweakAlternative | undefined {
  const name = readName(givenName, id);
  if (!name || typeof id !== "string" || !idPattern.test(id) || !isObject(set)) return undefined;
  const entries = Object.entries(set);
  if (entries.length > tweakLimits.set) return undefined;
  const read: TweakAlternative["set"] = {};
  for (const [variable, value] of entries) {
    const slider = sliders.find((item) => item.variable === variable);
    // It moves the slider, so it has to be a value that the slider can have. The unit belongs to the slider.
    const next = slider && typeof value === "string" ? Number(value.trim().replace(/[a-z%]+$/i, "") || NaN) : value;
    if (!variablePattern.test(variable) || (slider && (!isNumber(next) || next < slider.min || next > slider.max || (slider.scale && !slider.scale.includes(next))))) return undefined;
    if (!isNumber(next) && (typeof next !== "string" || next.length > tweakLimits.value)) return undefined;
    read[variable] = next;
  }
  return { id, name, set: read };
}

function readPart({ id, name: givenName, alternatives: givenAlternatives, selected, sliders: givenSliders }: Record<string, unknown>): TweakPart | undefined {
  const name = readName(givenName, id);
  const sliders = readAll(givenSliders, tweakLimits.sliders, readSlider);
  const alternatives = sliders && readAll(givenAlternatives, tweakLimits.alternatives, (item) => readAlternative(item, sliders));
  if (!name || typeof id !== "string" || !idPattern.test(id) || !alternatives || alternatives.length + sliders.length === 0) return undefined;
  if (!areUnique(alternatives.map((item) => item.id))) return undefined;
  const start = selected ?? alternatives[0]?.id ?? null;
  if (start !== null && !alternatives.some((item) => item.id === start)) return undefined;
  return { id, name, alternatives, selected: start as string | null, sliders };
}

/** Undefined when the description is wrong. An agent writes it, so its shape and size are checked before use. */
export function parseTweaks(value: unknown): TweakPart[] | undefined {
  const parts = readAll(value, tweakLimits.parts, readPart);
  if (!parts || !areUnique(parts.map(({ id }) => id))) return undefined;
  // Two parts with the same variable would undo each other, also after one of them is committed.
  const owned = parts.flatMap(({ sliders, alternatives }) => [...new Set([...sliders.map(({ variable }) => variable), ...alternatives.flatMap(({ set }) => Object.keys(set))])]);
  const own = parts.every(({ sliders }) => areUnique(sliders.map(({ variable }) => variable)));
  return own && areUnique(owned) ? parts : undefined;
}

export const startSettings = ({ selected, sliders }: TweakPart): TweakSettings => ({ alternative: selected, sliders: Object.fromEntries(sliders.map(({ variable, value }) => [variable, value])) });

/** Settings for a part that can have changed since they were made. What it does not offer any more starts again. */
export function fitSettings(part: TweakPart, settings: TweakSettings | undefined): TweakSettings {
  const start = startSettings(part);
  if (!settings) return start;
  const { alternative, sliders } = settings;
  return {
    alternative: part.alternatives.some(({ id }) => id === alternative) ? alternative : start.alternative,
    sliders: Object.fromEntries(part.sliders.map(({ variable, min, max, value, scale }) => {
      const current = sliders[variable] ?? value;
      return [variable, scale && !scale.includes(current) ? value : Math.min(max, Math.max(min, current))];
    })),
  };
}

/** An alternative can come with positions for the sliders. The others stay where they are. */
export function chooseAlternative({ alternatives, sliders }: TweakPart, settings: TweakSettings, id: string): TweakSettings {
  const chosen = alternatives.find((item) => item.id === id);
  if (!chosen) return settings;
  const moved = sliders.flatMap(({ variable }) => (isNumber(chosen.set[variable]) ? [[variable, chosen.set[variable]] as const] : []));
  return { alternative: id, sliders: { ...settings.sliders, ...Object.fromEntries(moved) } };
}

/** What a page gets: attributes of its root, by their names, and custom properties. */
export interface PageTweaks {
  attributes: Record<string, string>;
  variables: Record<string, string>;
}

export function pageTweaks(parts: readonly { part: TweakPart; settings: TweakSettings }[]): PageTweaks {
  const page: PageTweaks = { attributes: {}, variables: {} };
  for (const { part, settings } of parts) {
    const alternative = part.alternatives.find(({ id }) => id === settings.alternative);
    if (alternative) page.attributes[`data-tweak-${part.id}`] = alternative.id;
    for (const [variable, value] of Object.entries(alternative?.set ?? {})) page.variables[variable] = String(value);
    for (const { variable, unit, value } of part.sliders) page.variables[variable] = `${settings.sliders[variable] ?? value}${unit}`;
  }
  return page;
}

export const describeValue = ({ unit }: TweakSlider, value: number) => (unit === "" || unit === "%" ? `${value}${unit}` : `${value} ${unit}`);

/** In a few words, for people. */
export function describeSettings({ alternatives, sliders }: TweakPart, settings: TweakSettings) {
  const name = alternatives.find(({ id }) => id === settings.alternative)?.name;
  return [...(name === undefined ? [] : [name]), ...sliders.map((slider) => `${describeValue(slider, settings.sliders[slider.variable] ?? slider.value)} ${slider.name.toLowerCase()}`)].join(" · ");
}

const intros = { commit: "These settings are final for this version:", rethink: "This still misses the mark. The current settings are an example of it:" };

/** As the agent gets it, below the reference to the mockup. */
export function renderTweak(action: TweakAction, part: TweakPart, settings: TweakSettings) {
  const alternative = part.alternatives.find(({ id }) => id === settings.alternative);
  const lines = [
    ...(alternative ? [`- ${alternative.name} (data-tweak-${part.id}="${alternative.id}")`] : []),
    ...part.sliders.map(({ name, variable, unit, value }) => `- ${name}: ${settings.sliders[variable] ?? value}${unit} (${variable})`),
  ];
  return `${action === "commit" ? "Commit" : "Rethink"} “${part.name}” (${part.id}). ${intros[action]}\n\n${lines.join("\n")}`;
}

export interface SentTweak {
  action: TweakAction;
  name: string;
  /** Without what is only for the agent. */
  settings: string[];
}

const sent = new RegExp(String.raw`^(?:Commit “([^\r\n]+)” \([a-z][a-z0-9-]*\)\. ${intros.commit}|Rethink “([^\r\n]+)” \([a-z][a-z0-9-]*\)\. ${intros.rethink})\n\n((?:- [^\r\n]+ \([^()\r\n]+\)(?:\n|$))+)$`);

/** Reads it back out of a message, only to show it. Undefined for any other message. */
export function readTweak(message: string): SentTweak | undefined {
  const match = sent.exec(message);
  if (!match) return undefined;
  const settings = match[3]!.trimEnd().split("\n").map((line) => line.replace(/^- | \([^()]+\)$/g, ""));
  return { action: match[1] === undefined ? "rethink" : "commit", name: (match[1] ?? match[2])!, settings };
}

export function parseTweakCommit(value: unknown, read: Pick<CommandReader, "object" | "id" | "refuse">): TweakCommit {
  const input = read.object(value, "revisionId", "part", "settings");
  const { alternative, sliders } = read.object(input["settings"], "alternative", "sliders");
  const part = input["part"];
  const isId = (id: unknown): id is string => typeof id === "string" && idPattern.test(id);
  const isKnown = isObject(sliders) && Object.keys(sliders).length <= tweakLimits.sliders && Object.entries(sliders).every(([variable, amount]) => variablePattern.test(variable) && isNumber(amount));
  if (!isId(part) || (alternative !== null && !isId(alternative)) || !isKnown) return read.refuse("Invalid commit");
  return { revisionId: read.id(input["revisionId"], "revisionId"), part, settings: { alternative, sliders: sliders as Record<string, number> } };
}
