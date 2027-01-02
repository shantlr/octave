import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import type { AnyMessage } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { Adapter } from "../src/adapter.ts";
import { startAgent } from "../src/launch.ts";
import type { Provider } from "../src/providers.ts";

/** A command of the model, and whatever else it says about it. */
export type CommandUse = [command: string, input?: Record<string, unknown>];
type Item = { type: string; role?: string; call_id?: string; output?: unknown; content?: { text?: string }[] };

/** Codex says that this is a model of its own. Octave only accepts a subscription, so that one message is changed. */
const withAccount = () => new TransformStream<AnyMessage, AnyMessage>({
  transform: (message, controller) => controller.enqueue("method" in message && message.method === "_auth/status_update" ? { ...message, params: { authStatus: { kind: "account" } } } : message),
});

/** The installed Codex above a model that only follows a script, as `scriptedClaude`. There is no real account, and nothing leaves this computer. */
export async function scriptedCodex(home: string) {
  const plans: CommandUse[][] = [];
  const results: string[] = [];
  /** The last message of each turn. */
  const heard: string[] = [];
  let turn = 0;
  const server = createServer(async (request, response) => {
    let source = "";
    for await (const chunk of request) source += chunk;
    if (request.method !== "POST" || !request.url?.endsWith("/responses")) return void response.writeHead(request.method === "GET" ? 426 : 404).end("{}");
    const { input } = JSON.parse(source) as { input: Item[] };
    const answersOf = (which: number) => input.filter(({ type, call_id: id }) => type === "custom_tool_call_output" && id?.startsWith(`call_${which}_`));
    // A new message after a tool: the turn before it was stopped.
    if (input.at(-1)?.role === "user" && answersOf(turn).length > 0) turn += 1;
    const answered = answersOf(turn);
    // Codex also asks for a title, without tools.
    const isMain = input.some(({ type }) => type === "additional_tools") && plans[turn] !== undefined;
    if (isMain && answered.length === 0) heard.push(JSON.stringify(input.filter(({ role }) => role === "user").at(-1)));
    if (isMain && answered.length > 0) results[plans.slice(0, turn).flat().length + answered.length - 1] = JSON.stringify(answered.at(-1)!.output);
    const next = isMain ? plans[turn]![answered.length] : undefined;
    const id = `call_${turn}_${answered.length}`;
    if (isMain && !next) turn += 1;
    const item = next
      ? { type: "custom_tool_call", id, call_id: id, name: "exec", input: `text(await tools.exec_command(${JSON.stringify({ cmd: next[0], ...next[1] })}))` }
      : { type: "message", id: `message-${turn}`, role: "assistant", content: [{ type: "output_text", text: "Done." }] };
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const event of [
      { type: "response.created", response: { id: "response" } },
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response: { id: "response", usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
    ]) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(join(home, ".codex/config.toml"), `model_provider = "local"\n[model_providers.local]\nname = "Local"\nbase_url = "${url}/v1"\nwire_api = "responses"\n`);
  return {
    results,
    heard,
    /** The commands that the model uses in its next turn, one after the other. */
    plan: (...uses: CommandUse[]) => void plans.push(uses),
    start: (provider: Provider, cwd: string): Adapter => {
      const adapter = startAgent(provider, import.meta.url, cwd, { HOME: home });
      return Object.assign(Object.create(adapter) as Adapter, { stream: { writable: adapter.stream.writable, readable: adapter.stream.readable.pipeThrough(withAccount()) } });
    },
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    }),
  };
}
