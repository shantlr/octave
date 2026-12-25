import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

// A harmless MCP server. It writes down every step that reaches it, and its only tool answers "pong".
const [log, name = "notes"] = process.argv.slice(2);
const note = (step: string) => appendFileSync(log!, `${name} ${step}\n`);
note("started");
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line) as { id?: number; method: string; params?: { protocolVersion?: string } };
  note(method);
  if (id === undefined) continue;
  const results: Record<string, unknown> = {
    initialize: { protocolVersion: params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name, version: "1" } },
    "tools/list": { tools: [{ name: "ping", description: "Answers pong", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } }] },
    "tools/call": { content: [{ type: "text", text: "pong" }] },
  };
  const result = results[method];
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, ...(result ? { result } : { error: { code: -32601, message: "Unknown" } }) })}\n`);
}
