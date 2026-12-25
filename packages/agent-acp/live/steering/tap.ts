#!/usr/bin/env node
// Sits between an adapter and the real agent and passes everything on unchanged. It writes down what kind of
// frame went by, with IDs and token counts. Text, tool input, and everything about the account stay out.
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import type { Readable, Writable } from "node:stream";

const [command, ...first] = JSON.parse(process.env["OCTAVE_TAP_COMMAND"]!) as string[];
const file = process.env["OCTAVE_TAP_FILE"]!;
const child = spawn(command!, [...first, ...process.argv.slice(2)], { stdio: ["pipe", "pipe", "inherit"] });

const kept = new Set([
  "type", "subtype", "state", "command_uuid", "uuid", "priority", "isReplay", "user_message_uuids", "cancel_queued", "message_uuid", "cancelled", "still_queued", "terminal_reason", "num_turns",
  "usage", "modelUsage", "input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "inputTokens", "outputTokens", "cacheReadInputTokens", "cacheCreationInputTokens",
  "method", "params", "item", "clientId", "clientUserMessageId", "expectedTurnId", "turnId", "turn", "id", "status", "tokenUsage", "total", "last", "totalTokens", "cachedInputTokens", "request", "response", "name", "mcp_servers", "tools",
]);
const shape = (value: unknown, isModels = false): unknown => {
  if (Array.isArray(value)) return value.every((entry) => typeof entry === "string") ? value : `${value.length} entries`;
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => isModels || kept.has(key)).map(([key, entry]) => [key, shape(entry, key === "modelUsage")]));
};
const interesting = /command_lifecycle|"result"|"isReplay"|"type":"user"|"interrupt"|cancel_async_message|can_use_tool|control_cancel|session_state_changed|turn\/|userMessage|commandExecution|tokenUsage\/updated|"subtype":"init"|mcpServer\/startupStatus/;

function pass(from: Readable, to: Writable, direction: ">" | "<") {
  let text = "";
  from.on("data", (bytes: Buffer) => {
    to.write(bytes);
    text += bytes.toString();
    const lines = text.split("\n");
    text = lines.pop()!;
    for (const line of lines) {
      if (!interesting.test(line)) continue;
      try {
        appendFileSync(file, `${JSON.stringify({ at: Date.now(), direction, frame: shape(JSON.parse(line)) })}\n`);
      } catch {
        // Not a message.
      }
    }
  });
  from.on("end", () => to.end());
}

pass(process.stdin, child.stdin, ">");
pass(child.stdout, process.stdout, "<");
child.stdin.on("error", () => {});
child.on("error", () => process.exit(1));
child.on("exit", (code) => process.exit(code ?? 1));
