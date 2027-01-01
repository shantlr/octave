import { expect, test } from "vitest";
import type { SessionEvent } from "../src/events.ts";
import { Updates } from "../src/updates.ts";

test("Codex command output and late terminal data reach the failed activity", () => {
  const events: SessionEvent[] = [];
  const updates = new Updates(event => events.push(event), "/sample", "codex", true);
  const command = "check " + "x".repeat(900);
  updates.apply({ sessionUpdate: "tool_call_update", toolCallId: "a", status: "in_progress", rawInput: { command } });
  updates.apply({ sessionUpdate: "terminal_output_chunk", terminalId: "a", data: Buffer.from("No ").toString("base64") });
  updates.apply({ sessionUpdate: "tool_call_update", toolCallId: "a", status: "failed" });
  updates.apply({ sessionUpdate: "terminal_output_chunk", terminalId: "a", data: Buffer.from("file").toString("base64") });
  expect(events.at(-1)).toMatchObject({ status: "failed", input: JSON.stringify({ command }), detail: "No file" });
});

test("MCP image replies retain metadata alone", () => {
  const events: SessionEvent[] = [];
  const updates = new Updates(event => events.push(event), "/sample", "codex", true);
  updates.apply({ sessionUpdate: "tool_call_update", toolCallId: "a", status: "completed", rawOutput: {
    result: { content: [{ type: "text", text: "sample.png image/png 68 bytes" }, { type: "image", data: "image-data" }] },
  } });
  expect(events.at(-1)).toMatchObject({ detail: "sample.png image/png 68 bytes" });
  expect(JSON.stringify(events)).not.toContain("image-data");
});
