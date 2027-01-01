import { createServer } from "node:http";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { installedAdapter, startAdapter } from "../src/adapter.ts";
import type { Provider } from "../src/providers.ts";

export type ToolUse = [name: string, input: Record<string, unknown>];
type Part = { type: string; text?: string; tool_use_id?: string; is_error?: boolean; content?: string | { text?: string }[] };

/**
 * The installed Claude Code above a model that only follows a script. Its sandbox and its permission rules are its own, so an
 * agent that a test plays cannot show what they do. There is no account, and nothing leaves this computer.
 */
export async function scriptedClaude(home: string) {
  const plans: ToolUse[][] = [];
  /** What the model was told about each tool that it used, in order. */
  const results: { isError: boolean; text: string }[] = [];
  /** The last message of each turn. */
  const heard: string[] = [];
  let turn = 0;
  const server = createServer(async (request, response) => {
    let source = "";
    for await (const chunk of request) source += chunk;
    if (request.method !== "POST" || !request.url?.includes("/messages")) return void response.writeHead(404).end("{}");
    if (request.url.includes("count_tokens")) return void response.writeHead(200, { "content-type": "application/json" }).end('{"input_tokens":1}');
    const body = JSON.parse(source) as { model: string; stream?: boolean; tools?: unknown[]; messages: { role: string; content: string | Part[] }[] };
    const parts = body.messages.flatMap(({ content }) => (typeof content === "string" ? [] : content));
    const answered = parts.filter(({ type, tool_use_id: id }) => type === "tool_result" && id?.startsWith(`toolu_${turn}_`));
    const next = body.tools?.length ? plans[turn]?.[answered.length] : undefined;
    const last = answered.at(-1);
    if (body.tools?.length && plans[turn] && !last) heard.push(JSON.stringify(body.messages.filter(({ role }) => role === "user").at(-1)));
    if (body.tools?.length && last) {
      const text = typeof last.content === "string" ? last.content : (last.content ?? []).map((part) => part.text ?? "").join("");
      results[plans.slice(0, turn).flat().length + answered.length - 1] = { isError: last.is_error === true, text };
    }
    const id = `toolu_${turn}_${answered.length}`;
    if (body.tools?.length && plans[turn] && !next) turn += 1;
    const block = next ? { type: "tool_use", id, name: next[0], input: next[1] } : { type: "text", text: "Done." };
    const usage = { input_tokens: 1, output_tokens: 1 };
    const message = { id: `msg_${id}`, type: "message", role: "assistant", model: body.model, content: [] as unknown[], stop_reason: null as string | null, stop_sequence: null, usage };
    const stop = next ? "tool_use" : "end_turn";
    if (!body.stream) return void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ...message, content: [block], stop_reason: stop }));
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const event of [
      { type: "message_start", message },
      { type: "content_block_start", index: 0, content_block: next ? { ...block, input: {} } : { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: next ? { type: "input_json_delta", partial_json: JSON.stringify(next[1]) } : { type: "text_delta", text: "Done." } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage },
      { type: "message_stop" },
    ]) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  mkdirSync(join(home, ".claude"), { recursive: true });
  return {
    results,
    heard,
    /** The tools that the model uses in its next turn, one after the other. */
    plan: (...uses: ToolUse[]) => void plans.push(uses),
    /** `within` is a program that starts Claude Code. */
    start: (provider: Provider, cwd: string, within: string[] = []) => {
      const { command, args, env } = installedAdapter(provider.packageName, import.meta.url);
      const [program, ...rest] = [...within, command, ...args];
      return startAdapter({ command: program!, args: rest, env: {
        ...env, ...provider.env, HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
        // Not a credential. It only makes Claude Code start like one with a subscription.
        CLAUDE_CODE_OAUTH_TOKEN: "sample", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      } }, cwd);
    },
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    }),
  };
}
