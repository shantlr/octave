import { homedir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { ContentBlock, SessionUpdate, type ToolCallUpdate } from "@agentclientprotocol/sdk/experimental/v2/unstable";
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
  readonly #calls = new Map<string, ToolCallUpdate>();
  readonly #activities = new Map<string, SessionEvent>();
  readonly #messages = new Map<string, string>();
  readonly #natives = new Map<string, unknown>();
  readonly #notices = new Set<string>();
  #lastMessageId: string | undefined;
  readonly counts: UpdateCounts = { received: 0, duplicates: 0, ignored: 0 };

  constructor(emit: (event: SessionEvent) => void, cwd: string, backendId: BackendId) {
    this.#emit = emit;
    this.#backendId = backendId;
    this.#cwd = cwd;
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
    else if (ignored.has(update.sessionUpdate)) this.counts.ignored += 1;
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
    const event: SessionEvent = { type: "activity", activityId: call.toolCallId, tool: call.name ?? call.kind ?? "tool", title: shortenPaths(call.title ?? "", this.#cwd).slice(0, 500), status, effect: effectOf(call, this.#backendId) };
    if (isDeepStrictEqual(this.#activities.get(call.toolCallId), event)) {
      this.counts.duplicates += 1;
      return;
    }
    this.#activities.set(call.toolCallId, event);
    this.#emit(event);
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
