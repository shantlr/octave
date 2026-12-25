import { homedir, userInfo } from "node:os";
import { methods, type AnyMessage, type Stream } from "@agentclientprotocol/sdk/experimental/v2/unstable";

/** One message between Octave and an adapter. `at` is in milliseconds since the start. */
export interface Frame {
  at: number;
  from: "octave" | "agent";
  message: AnyMessage;
}

export interface Manifest {
  backendId: string;
  adapterVersion: string;
  protocolVersion: number;
  scenario: string;
  recordedOn: string;
  /** False when the agent was cut off, so nobody takes the end for a real one. */
  isComplete: boolean;
}

/** Keeps the messages of a connection in memory. Nothing is written before it went through `sanitize`. */
export function tap(stream: Stream, frames: Frame[], startedAt = performance.now()): Stream {
  const watch = (from: Frame["from"]) =>
    new TransformStream<AnyMessage, AnyMessage>({
      transform(message, controller) {
        frames.push({ at: Math.round(performance.now() - startedAt), from, message: structuredClone(message) });
        controller.enqueue(message);
      },
    });
  const outgoing = watch("octave");
  // The other direction reports a connection that broke.
  outgoing.readable.pipeTo(stream.writable).catch(() => {});
  return { readable: stream.readable.pipeThrough(watch("agent")), writable: outgoing.writable };
}

/** Everything that may stay in a recording. Fields that are not listed disappear, also those of a later adapter version. */
const keptFields = new Set([
  "jsonrpc", "id", "method", "params", "result", "error", "code", "protocolVersion", "info", "name", "version", "capabilities", "session", "options",
  "sessionId", "cwd", "configOptions", "configId", "category", "type", "value", "currentValue", "groupId", "title", "description", "prompt", "text",
  "idempotencyKey", "update", "sessionUpdate", "state", "stopReason", "background", "messageId", "content", "toolCallId", "kind", "status",
  "optionId", "outcome", "subject", "toolCall", "command", "used", "size", "cost", "amount", "currency", "pools", "poolId", "meters", "meterId",
  "authStatus", "_meta", "quota", "model_usage", "model", "token_count", "inputTokens", "cachedInputTokens", "outputTokens",
  "cachedWriteTokens", "cacheWriteInputTokens", "reasoningOutputTokens", "totalTokens", "severity", "plan", "planId", "entries", "priority", "mode", "jetbrains", "air", "reasoningEfforts", "values", "recommended",
]);
/** Of these, nothing inside is worth keeping. */
const privateUpdates = new Set(["agent_thought_chunk", "agent_thought", "available_commands_update", "session_info_update", "cursor_update", "terminal_update", "terminal_output_chunk", "tool_call_content_chunk"]);
const idFields = new Set(["sessionId", "messageId", "toolCallId", "idempotencyKey", "planId"]);

/** Removes what could identify a person, their computer or their account. Throws when something could still do so. */
export function sanitize(frames: Frame[], cwd: string): Frame[] {
  const ids = new Map<string, string>();
  const counts = new Map<string, number>();
  const rename = (field: string, id: string) => {
    if (!ids.has(id)) {
      const count = (counts.get(field) ?? 0) + 1;
      counts.set(field, count);
      ids.set(id, `${field.replace(/Id$|Key$/, "")}-${count}`);
    }
    return ids.get(id)!;
  };
  const clean = (value: unknown, field: string): unknown => {
    if (typeof value === "string") return idFields.has(field) ? rename(field, value) : value.replaceAll(cwd, "/project").replaceAll(homedir(), "/home/you");
    if (field === "pools" && Array.isArray(value)) return value.filter((pool: { poolId?: string }) => ["plan", "codex"].includes(pool.poolId ?? "")).map((pool) => clean(pool, field));
    if (Array.isArray(value)) return value.map((entry) => clean(entry, field));
    if (typeof value !== "object" || value === null) return value;
    if (field === "authStatus") return { kind: (value as { kind?: unknown }).kind };
    // Tool output can be anything on this computer. Titles and states are enough to replay what Octave shows.
    if (field === "update" && "toolCallId" in value) value = { ...value, content: undefined };
    if (field === "capabilities") return {};
    // What the account can still use, and why, is nobody's business. Only the plan itself matters for a replay.
    if (field === "pools") return { poolId: (value as { poolId?: unknown }).poolId, state: "available", meters: [] };
    return Object.fromEntries(Object.entries(value as object).filter(([key, entry]) => keptFields.has(key) && entry !== undefined).map(([key, entry]) => [key, clean(entry, key)]));
  };

  const kept = frames.filter(({ message }) => {
    const { method, params } = message as { method?: string; params?: { update?: { sessionUpdate?: string } } };
    return method !== methods.client.session.update || !privateUpdates.has(params?.update?.sessionUpdate ?? "");
  });
  const signIn = kept.filter(({ message }) => (message as { method?: string }).method === methods.agent.auth.status).map(({ message }) => (message as { id?: unknown }).id);
  const result = kept.map((frame): Frame => {
    const message = clean(frame.message, "message") as Record<string, unknown>;
    if (frame.from === "agent" && !("method" in message) && signIn.includes(message["id"])) message["result"] = { state: "authenticated" };
    if (message["method"] === methods.client.auth.statusUpdate) message["params"] = { state: "authenticated" };
    if ("error" in message) message["error"] = { code: (message["error"] as { code: number }).code, message: "An error" };
    return { ...frame, message: message as unknown as AnyMessage };
  });
  const text = JSON.stringify(result);
  for (const [what, pattern] of [["an email address", /[\w.+-]+@[\w-]+\.\w{2,}/], ["a personal folder", /\/(?:Users|home)\/(?!you\b)/], ["a temporary folder", /\/var\/folders\//], ["an ID", /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/], ["a key", /\bsk-[\w-]{10,}/]] as const) {
    if (pattern.test(text)) throw new Error(`The recording still has ${what}, so it was not saved`);
  }
  if (text.includes(userInfo().username)) throw new Error("The recording still has the name of the user, so it was not saved");
  return result;
}

export interface Recording {
  manifest: Manifest;
  frames: Frame[];
}

export function writeRecording({ manifest, frames }: Recording) {
  return `${[manifest, ...frames].map((line) => JSON.stringify(line)).join("\n")}\n`;
}

export function readRecording(text: string): Recording {
  const [manifest, ...frames] = text.trim().split("\n").map((line) => JSON.parse(line) as unknown);
  return { manifest: manifest as Manifest, frames: frames as Frame[] };
}
