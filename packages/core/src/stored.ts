import type { AgentBackend, AgentCatalog, AgentQuota } from "@octave/contracts";

// Checks what earlier starts left behind. A row can be damaged or come from another version, and none of this is worth a failed start.

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";
const isTextOrNull = (value: unknown) => value === null || isText(value);
const isNumberOrNull = (value: unknown) => value === null || (typeof value === "number" && Number.isFinite(value));
const isListOf = (check: (value: unknown) => boolean) => (value: unknown) => Array.isArray(value) && value.every(check);

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

const isOption = (value: unknown) => isObject(value) && isText(value["id"]) && isText(value["name"]) && (value["description"] === undefined || isText(value["description"]));
const isModel = (value: unknown) => isOption(value) && isListOf(isOption)((value as Record<string, unknown>)["thinkingLevels"]);

const unavailableReasons = ["not-installed", "signed-out", "billing-unclear", "start-failed", "start-timeout"];

function isAvailability(value: unknown) {
  if (!isObject(value)) return false;
  if (value["status"] === "unavailable") return unavailableReasons.includes(value["reason"] as string);
  return value["status"] === "available" || value["status"] === "unchecked" || value["status"] === "checking";
}

function isBackend(value: unknown): value is AgentBackend {
  if (!isObject(value) || !isOption(value)) return false;
  const { kind, availability, models, thinkingLevels, defaults } = value;
  return (kind === "live" || kind === "sample") && isAvailability(availability) && isListOf(isModel)(models) && isListOf(isOption)(thinkingLevels) &&
    isObject(defaults) && isTextOrNull(defaults["modelId"]) && isTextOrNull(defaults["thinkingId"]);
}

/** Keeps every backend that is whole. The others start as if nobody had asked them. */
export function readCatalog(text: string): { catalog: AgentCatalog; isDamaged: boolean } {
  const value = parse(text);
  const stored = isObject(value) && Array.isArray(value["backends"]) ? (value["backends"] as unknown[]) : undefined;
  const backends = stored?.filter(isBackend) ?? [];
  return { catalog: { backends }, isDamaged: backends.length !== stored?.length };
}

function isMeter(value: unknown) {
  return isObject(value) && isText(value["meterId"]) &&
    ["label", "unit", "status", "resetsAt", "window"].every((name) => isTextOrNull(value[name])) &&
    ["usedPercent", "used", "limit", "remaining"].every((name) => isNumberOrNull(value[name]));
}

const isPool = (value: unknown) => isObject(value) && isText(value["poolId"]) && isTextOrNull(value["label"]) && isTextOrNull(value["state"]) && isListOf(isMeter)(value["meters"]);

/** Undefined when it cannot be trusted. A part of it could be mistaken for the whole. */
export function readQuota(backendId: string, text: string): AgentQuota | undefined {
  const value = parse(text);
  if (!isObject(value) || value["backendId"] !== backendId || !isNumberOrNull(value["failedAt"])) return undefined;
  const { snapshot } = value;
  const isValid = snapshot === null || (isObject(snapshot) && typeof snapshot["receivedAt"] === "number" && Number.isFinite(snapshot["receivedAt"]) && isListOf(isPool)(snapshot["pools"]));
  return isValid ? (value as unknown as AgentQuota) : undefined;
}

export function readSidebarOrder(text: string): string[] | undefined {
  const value = parse(text);
  return isListOf(isText)(value) ? (value as string[]) : undefined;
}
