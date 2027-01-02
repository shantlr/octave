import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

interface ModelRequest {
  stream?: boolean;
  tools?: { name: string }[];
  messages: { role: string; content: string | { type: string; content?: unknown }[] }[];
}

/** Stands in for the model of Claude Code on this computer. It calls a tool once for each message of the person, then answers: the first of `tools` that it is offered, so a helper can get another one. `input` gets everything that the model was sent. */
export async function startLocalClaudeModel(tools: string | string[], input: (request: string, tool: string) => unknown) {
  const requests: ModelRequest[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (request.method !== "POST" || !request.url?.startsWith("/v1/messages")) return void response.writeHead(404).end();
      const body = JSON.parse(Buffer.concat(chunks).toString()) as ModelRequest;
      if (request.url.includes("count_tokens")) return void response.writeHead(200, { "content-type": "application/json" }).end(`{"input_tokens":1}`);
      requests.push(body);
      // Claude Code can put notes of its own after the result.
      const last = body.messages.findLast(({ role }) => role === "user")!;
      const hasCalled = typeof last.content !== "string" && last.content.some(({ type }) => type === "tool_result");
      const tool = [tools].flat().find((name) => body.tools?.some((offered) => offered.name === name));
      const block = tool && !hasCalled ? { type: "tool_use", id: `call-${requests.length}`, name: tool, input: {} } : { type: "text", text: "" };
      const delta = block.type === "tool_use" ? { type: "input_json_delta", partial_json: JSON.stringify(input(JSON.stringify(body.messages), tool!)) } : { type: "text_delta", text: "Done" };
      const stop = block.type === "tool_use" ? "tool_use" : "end_turn";
      const message = { id: `message-${requests.length}`, type: "message", role: "assistant", model: "claude-haiku-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
      if (!body.stream) return void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ...message, content: [{ type: "text", text: "Done" }], stop_reason: "end_turn" }));
      const events = [
        { type: "message_start", message },
        { type: "content_block_start", index: 0, content_block: block },
        { type: "content_block_delta", index: 0, delta },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } },
        { type: "message_stop" },
      ];
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    offered: () => new Set(requests.flatMap(({ tools }) => (tools ?? []).map(({ name }) => name))),
    results: () => JSON.stringify(requests.flatMap(({ messages }) => messages.flatMap(({ content }) => (typeof content === "string" ? [] : content.filter(({ type }) => type === "tool_result"))))),
    stop: () => new Promise((resolve) => (server.close(resolve), server.closeAllConnections())),
  };
}
