import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

interface ModelRequest {
  tools?: { name?: string }[];
  input: { type: string; output?: unknown }[];
}

/** Stands in for the model of Codex on this computer. It calls one tool once for each message of the person, then answers. `input` gets everything that the model was sent. */
export async function startLocalModel({ namespace, name, input } = { namespace: "mcp__notes", name: "ping", input: (_request: string): unknown => ({}) }) {
  const requests: ModelRequest[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (request.method !== "POST") return void response.writeHead(404).end();
      const body = JSON.parse(Buffer.concat(chunks).toString()) as ModelRequest;
      requests.push(body);
      const hasCalled = body.input.at(-1)?.type === "function_call_output";
      const item = hasCalled
        ? { type: "message", id: "message", role: "assistant", content: [{ type: "output_text", text: "Done" }] }
        : { type: "function_call", id: "call", call_id: "call", namespace, name, arguments: JSON.stringify(input(JSON.stringify(body.input))) };
      const events = [
        { type: "response.created", response: { id: "response" } },
        { type: "response.output_item.done", output_index: 0, item },
        { type: "response.completed", response: { id: "response", usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
      ];
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    /** Names of all tools the model was offered. Codex also asks for a title, without tools. */
    lastRequest: () => JSON.stringify(requests.at(-1)),
    requests,
    offered: () => new Set(requests.flatMap(({ tools }) => (tools ?? []).map(({ name }) => name))),
    /** What came back for the calls. */
    results: () => JSON.stringify(requests.flatMap(({ input }) => input.filter(({ type }) => type === "function_call_output").map(({ output }) => output))),
    stop: () => new Promise((resolve) => (server.close(resolve), server.closeAllConnections())),
  };
}
