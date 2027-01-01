import type { BackgroundCheck } from "@octave/contracts";
import { homedir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { ContentBlock, SessionUpdate, ToolCallContent, type ToolCallUpdate } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { BackendId } from "./backends.ts";
import { effectOf } from "./effects.ts";
import type { SessionEvent } from "./events.ts";

/** Known to Octave in another way, private, or only useful inside the adapter. */
const ignored = new Set([
  "agent_thought_chunk", "agent_thought", "user_message", "user_message_chunk", "available_commands_update", "session_info_update",
  "cursor_update", "terminal_update", "terminal_output_chunk", "tool_call_content_chunk", "prompt_suggestions_update", "replay_complete",
]);

const maxPayload = 8 * 1024;

export interface UpdateCounts {
  received: number;
  duplicates: number;
  ignored: number;
}

/** Turns what an adapter sends into events, and drops what it sends twice. */
export class Updates {
  readonly #emit: (event: SessionEvent) => void;
  readonly #cwd: string;
  readonly #backendId: BackendId;
  readonly #keepDetails: boolean;
  readonly #output = new Map<string, string>();
  readonly #calls = new Map<string, ToolCallUpdate>();
  readonly #activities = new Map<string, SessionEvent>();
  readonly #messages = new Map<string, string>();
  readonly #natives = new Map<string, unknown>();
  readonly #notices = new Set<string>();
  #lastMessageId: string | undefined;
  readonly counts: UpdateCounts = { received: 0, duplicates: 0, ignored: 0 };

  constructor(emit: (event: SessionEvent) => void, cwd: string, backendId: BackendId, keepDetails = false) {
    this.#keepDetails = keepDetails;
    this.#emit = emit;
    this.#backendId = backendId;
    this.#cwd = cwd;
  }

  terminalFinished({ id, exitCode, output }: BackgroundCheck) {
    if (!this.#keepDetails) return;
    this.#output.set(id, [exitCode === undefined ? "" : `Exit ${exitCode}`, output].filter(Boolean).join("\n"));
    const call = this.#calls.get(id);
    if (call && (call.status === "completed" || call.status === "failed")) this.#updateCall(call);
  }

  apply(update: SessionUpdate) {
    if (SessionUpdate.isAgentMessageChunk(update)) {
      // A chunk has no number of its own, so an identical one can be real text. Only whole messages are compared.
      if (ContentBlock.isText(update.content)) this.#addText(update.messageId, update.content.text);
    } else if (SessionUpdate.isAgentMessage(update)) {
      const text = (update.content ?? []).filter((block) => ContentBlock.isText(block)).map((block) => block.text).join("");
      const known = this.#messages.get(update.messageId) ?? "";
      if (text.length > known.length && text.startsWith(known)) this.#addText(update.messageId, text.slice(known.length));
      else this.counts.duplicates += 1;
    } else if (SessionUpdate.isToolCallUpdate(update)) this.#updateCall(update);
    else if (this.#keepDetails && this.#backendId === "codex" &&
      (SessionUpdate.isTerminalUpdate(update) || SessionUpdate.isTerminalOutputChunk(update))) {
      const id = update.terminalId;
      const snapshot = SessionUpdate.isTerminalUpdate(update);
      const data = snapshot ? update.output?.data : update.data;
      if (data) {
        const previous = snapshot ? "" : this.#output.get(id) ?? "";
        this.#output.set(id, (previous + Buffer.from(data, "base64").toString()).slice(0, maxPayload + 1));
      }
      const call = this.#calls.get(id);
      if (call && (call.status === "completed" || call.status === "failed")) this.#updateCall(call);
    }
    else if (this.#keepDetails && SessionUpdate.isToolCallContentChunk(update)) {
      const text = displayText(update.content);
      if (text) this.#output.set(update.toolCallId, ((this.#output.get(update.toolCallId) ?? "") + text).slice(0, maxPayload + 1));
    } else if (ignored.has(update.sessionUpdate)) this.counts.ignored += 1;
    else this.#passOn(update);
  }

  /** The next text begins a reply of its own. */
  startReply() {
    this.#lastMessageId = undefined;
  }

  #addText(messageId: string, text: string) {
    if (text === "") return;
    const known = this.#messages.get(messageId);
    // Keep the paragraph gap for consumers that collect a single document.
    const gap = this.#lastMessageId !== undefined && messageId !== this.#lastMessageId ? "\n\n" : "";
    this.#messages.set(messageId, (known ?? "") + text);
    this.#lastMessageId = messageId;
    this.#emit({ type: "text", text: gap + text, ...(gap && { startsMessage: true }) });
  }

  #updateCall(update: ToolCallUpdate) {
    // A field that is left out keeps its value.
    const given = Object.fromEntries(Object.entries(update).filter(([, value]) => value !== undefined && value !== null));
    const call = { ...this.#calls.get(update.toolCallId), ...given } as ToolCallUpdate;
    this.#calls.set(update.toolCallId, call);
    const status = call.status === "completed" ? "completed" : call.status === "failed" || call.status === "cancelled" ? "failed" : "running";
    const input = this.#keepDetails ? JSON.stringify(call.rawInput) ?? call.title : undefined;
    const display = call.content?.map(displayText).filter(Boolean).join("\n") || this.#output.get(call.toolCallId);
    // Structured MCP responses may contain image bytes. Only retain their text blocks.
    const fallback = outputText(call.rawOutput);
    const detail = this.#keepDetails && status !== "running"
      ? shortenPaths(display ?? fallback, this.#cwd) : undefined;
    const event: SessionEvent = {
      type: "activity", activityId: call.toolCallId, tool: call.name ?? call.kind ?? "tool",
      title: shortenPaths(call.title ?? "", this.#cwd).slice(0, 500), status, effect: effectOf(call, this.#backendId),
      ...(input !== undefined && { input: input.slice(0, maxPayload + 1) }),
      ...(detail !== undefined && { detail: detail.length > maxPayload ? detail.slice(0, maxPayload) + "…" : detail }),
    };
    if (isDeepStrictEqual(this.#activities.get(call.toolCallId), event)) {
      this.counts.duplicates += 1;
      return;
    }
    this.#activities.set(call.toolCallId, event);
    this.#emit({ ...event, atMs: Date.now() });
  }

  #passOn({ sessionUpdate: name, ...payload }: SessionUpdate) {
    const known = name === "notice" ? this.#notices.has(JSON.stringify(payload)) : isDeepStrictEqual(this.#natives.get(name), payload);
    if (known) {
      this.counts.duplicates += 1;
      return;
    }
    if (name === "notice") this.#notices.add(JSON.stringify(payload));
    else this.#natives.set(name, payload);
    this.#emit({ type: "native", name, payload: JSON.stringify(payload).length > maxPayload ? { omitted: "too large" } : payload });
  }
}

/** Codex names files by their full path, which says a lot about this computer and nothing about the work. */
export function shortenPaths(text: string, cwd: string) {
  return text.replaceAll(`${cwd}/`, "").replaceAll(cwd, ".").replaceAll(homedir(), "~");
}

// Codex can send a structured MCP result instead of display blocks.
function outputText(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (!raw || typeof raw !== "object") return "";
  const value = raw as Record<string, unknown>;
  if (Array.isArray(value["content"])) return value["content"].map((item: unknown) =>
    item && typeof item === "object" && "text" in item && typeof item.text === "string" ? item.text : "").filter(Boolean).join("\n");
  for (const key of ["result", "error", "message", "aggregatedOutput", "output"]) {
    if (value[key] != null) return outputText(value[key]);
  }
  return "";
}

// Keep image bytes out of the activity record.
function displayText(part: ToolCallContent) {
  if (ToolCallContent.isContent(part) && ContentBlock.isText(part.content)) return part.content.text;
  if (ToolCallContent.isDiff(part)) return part.patch?.text;
  return undefined;
}
