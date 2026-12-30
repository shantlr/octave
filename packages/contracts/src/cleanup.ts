import type { CommandReader } from "./ideas.ts";

/** What Octave tidies up by itself, each after its own waiting time: closed discussions are compressed, merged branches are deleted. */
export const cleanupKinds = ["discussions", "branches"] as const;
export type CleanupKind = (typeof cleanupKinds)[number];

export const cleanupWaits = ["24h", "7d", "30d", "never"] as const;
export type CleanupWait = (typeof cleanupWaits)[number];

/** Counted from the closing of a discussion, or from the merge of a branch. */
export type CleanupTiming = Record<CleanupKind, CleanupWait>;

/** Until the person has chosen something else. */
export const defaultCleanupTiming: Readonly<CleanupTiming> = { discussions: "24h", branches: "7d" };

/** What a project has chosen for itself. A missing kind follows the choice for all projects. */
export type CleanupOverride = Partial<CleanupTiming>;

export type CleanupCommand =
  | { type: "cleanup.save"; kind: CleanupKind; wait: CleanupWait }
  /** Whether dropped implementations go as well, with everything in them. They wait as long as merged branches do, from the closing of their discussion. */
  | { type: "cleanup.include-dropped"; isIncluded: boolean };
export type CleanupChange = { type: "cleanup-timing.changed"; timing: CleanupTiming } | { type: "cleanup-dropped.changed"; isIncluded: boolean };

/** Undefined when nothing is left, so a project without a choice looks the same however it got there. */
export function overrideCleanup(override: CleanupOverride | undefined, kind: CleanupKind, wait: CleanupWait | null): CleanupOverride | undefined {
  const chosen = { ...override, [kind]: wait };
  const entries = cleanupKinds.flatMap((name) => (chosen[name] ? [[name, chosen[name]]] : []));
  return entries.length > 0 ? (Object.fromEntries(entries) as CleanupOverride) : undefined;
}

const parseWait = (value: unknown, read: CommandReader) => cleanupWaits.find((wait) => wait === value) ?? read.refuse("Invalid waiting time");

export function parseCleanupOverride(value: unknown, read: CommandReader): CleanupOverride {
  const input = read.object(value, ...cleanupKinds);
  return Object.fromEntries(cleanupKinds.filter((kind) => input[kind] !== undefined).map((kind) => [kind, parseWait(input[kind], read)]));
}

/** Undefined when the command belongs to another part of Octave. */
export function parseCleanupCommand(input: Record<string, unknown>, read: CommandReader): CleanupCommand | undefined {
  if (input["type"] === "cleanup.include-dropped") {
    read.fields("isIncluded");
    const isIncluded = input["isIncluded"];
    return { type: "cleanup.include-dropped", isIncluded: typeof isIncluded === "boolean" ? isIncluded : read.refuse("Invalid isIncluded") };
  }
  if (input["type"] !== "cleanup.save") return undefined;
  read.fields("kind", "wait");
  const kind = cleanupKinds.find((name) => name === input["kind"]) ?? read.refuse("Invalid kind");
  return { type: "cleanup.save", kind, wait: parseWait(input["wait"], read) };
}
