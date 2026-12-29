import { randomUUID } from "node:crypto";
import type { Frame, Program } from "./listen.ts";

interface Received {
  uuid: string;
  text: string;
  /** `next` is read after the current tool, `later` after the running answer. Missing for a message that starts a turn. */
  priority: string | undefined;
}

const model = "claude-haiku-5-5";
const webFetch: { name: string; input: Frame } = { name: "WebFetch", input: { url: "https://example.com", prompt: "heading" } };
type Servers = Record<string, { url: string; headers: Record<string, string> }>;
type Hooks = Record<string, { matcher?: string; hookCallbackIds: string[] }[]>;
const applied = { settings: "settings_applied", disallowedTools: "disallowed_tools_applied", additionalDirectories: "additional_directories_applied", mcpServers: "mcp_servers_applied" };

/**
 * Plays Claude Code below its adapter 0.119.2, one frame at a time. The order of frames is that of a real run
 * on 25 December 2026. A test decides when anything happens.
 */
export class FakeClaude {
  /** Every message that reached the agent, in order. */
  readonly received: Received[] = [];
  readonly interrupts: Frame[] = [];
  readonly withdrawals: string[] = [];
  /** The session that it goes on with. */
  resumed: string | undefined;
  /** Whether a message can still be taken back. */
  canWithdraw = true;
  /** Messages that wait in the queue of the agent. */
  readonly #unread = new Set<string>();
  #program!: Program;
  sessionId = "";
  /** How the adapter started it. */
  argv: string[] = [];
  /** Where it works. */
  folder = "";
  /** What it may do without asking. */
  mode: unknown;
  refuseModeChange = false;
  holdModeChange?: () => void;
  /** Without an account, as for someone who never used Claude Code. */
  isSignedIn = true;
  /** What else it says about its default model, such as another name or its effort levels. */
  defaultModel: Frame = {};
  /** Never says who is signed in. */
  isSilent = false;
  /** Works with a key, which costs extra. */
  usesKey = false;
  weeklyUsage: number | undefined;
  weeklyReset: string | null = null;
  #total = 0;
  #answers = new Map<string, (response: Frame) => void>();
  #servers: Servers = {};
  #hooks: Hooks = {};
  #listed: Promise<unknown> = Promise.resolve();
  #waiters: (() => void)[] = [];

  start(program: Program) {
    const { argv } = program;
    if (argv.includes("auth")) {
      if (this.isSilent) return;
      if (this.usesKey) return program.end(JSON.stringify({ loggedIn: true, authMethod: "api_key", apiProvider: "firstParty", apiKeySource: "ANTHROPIC_API_KEY", email: "someone@example.com" }));
      program.end(JSON.stringify(this.isSignedIn ? { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max" } : { loggedIn: false, authMethod: "none", apiProvider: "firstParty" }));
      return;
    }
    this.#program = program;
    this.argv = argv;
    this.folder = program.cwd;
    const valueOf = (name: string) => argv.find((argument) => argument.startsWith(`${name}=`))?.split("=")[1] ?? (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
    this.mode = valueOf("--permission-mode");
    this.resumed = valueOf("--resume");
    this.sessionId = this.resumed ?? valueOf("--session-id") ?? randomUUID();
  }

  receive(frame: Frame, program: Program) {
    if (frame["type"] === "user") {
      const content = (frame["message"] as { content: { text?: string }[] | string }).content;
      const text = typeof content === "string" ? content : content.map((block) => block.text ?? "").join("");
      const message = { uuid: frame["uuid"] as string, text, priority: frame["priority"] as string | undefined };
      this.received.push(message);
      this.#unread.add(message.uuid);
      this.lifecycle(message.uuid, "queued");
    } else if (frame["type"] === "control_response") {
      const response = frame["response"] as { request_id: string; response: Frame };
      this.#answers.get(response.request_id)?.(response.response);
    } else if (frame["type"] === "control_request") {
      const request = frame["request"] as Frame;
      if (this.holdModeChange && request["subtype"] === "set_permission_mode") return this.holdModeChange();
      if (this.refuseModeChange && request["subtype"] === "set_permission_mode") {
        program.send({ type: "control_response", response: { subtype: "error", request_id: frame["request_id"], error: "Mode unavailable" } });
        return;
      }
      const response = this.#answer(request);
      program.send({ type: "control_response", response: { subtype: "success", request_id: frame["request_id"], response } });
    }
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const wake of waiters) wake();
  }

  #answer(request: Frame): Frame {
    switch (request["subtype"]) {
      case "initialize":
        this.#servers = (request["mcpServers"] ?? {}) as Servers;
        this.#hooks = (request["hooks"] ?? {}) as Hooks;
        return {
          // The SDK ends the session when Claude Code does not confirm what the request carried.
          ...Object.fromEntries(Object.entries(applied).flatMap(([name, answer]) => (request[name] === undefined ? [] : [[answer, true]]))),
          commands: [],
          models: [{ value: "default", resolvedModel: model, displayName: "Default", description: "", supportsAutoMode: true, ...this.defaultModel }, { value: "haiku", resolvedModel: model, displayName: "Haiku", description: "", supportsAutoMode: true }],
          account: this.isSilent || this.usesKey ? {} : this.isSignedIn ? { tokenSource: "claude.ai", subscriptionType: "Claude Max", apiProvider: "firstParty" } : {},
          output_style: "default",
          available_output_styles: ["default"],
        };
      case "get_usage":
        return this.weeklyUsage === undefined ? {} : {
          session: { total_cost_usd: 0, total_api_duration_ms: 0, total_duration_ms: 0, model_usage: {} },
          subscription_type: "max",
          rate_limits_available: true,
          rate_limits: { seven_day: { utilization: this.weeklyUsage, resets_at: this.weeklyReset } },
          behaviors: null,
        };
      case "get_settings":
        return { effective: {}, sources: [], applied: { model, effort: null } };
      case "set_permission_mode":
        this.mode = request["mode"];
        return { mode: request["mode"] };
      case "interrupt": {
        this.interrupts.push(request);
        const cancelled = [...this.#unread];
        this.#unread.clear();
        for (const uuid of cancelled) this.lifecycle(uuid, "cancelled");
        return { still_queued: [], cancelled };
      }
      case "cancel_async_message":
        this.withdrawals.push(request["message_uuid"] as string);
        return { cancelled: this.canWithdraw };
      default:
        return {};
    }
  }

  /** Calls a tool that Octave offers, over the connection that the adapter opened for it. */
  async callTool(server: string, name: string, input: unknown) {
    await this.#listed;
    const id = randomUUID();
    const tool = { name: `mcp__${server}__${name}`, input };
    this.usesTool(id, tool);
    // The adapter learns from these which session the call belongs to.
    for (const { matcher, hookCallbackIds } of this.#hooks["PreToolUse"] ?? []) {
      if (matcher && !new RegExp(`^(?:${matcher})$`).test(tool.name)) continue;
      for (const callbackId of hookCallbackIds) {
        const requestId = `hook-${callbackId}-${id}`;
        const answered = new Promise((resolve) => this.#answers.set(requestId, resolve));
        this.send({ type: "control_request", request_id: requestId, request: { subtype: "hook_callback", callback_id: callbackId, tool_use_id: id, input: { hook_event_name: "PreToolUse", session_id: this.sessionId, transcript_path: "/", cwd: "/", tool_name: tool.name, tool_input: input, tool_use_id: id } } });
        await answered;
      }
    }
    const answer = await this.#request(server, "tools/call", { name, arguments: input }, { "claudecode/toolUseId": id });
    this.toolEnds(id);
    return answer;
  }

  async #request(server: string, method: string, params: Frame, meta: Frame = {}) {
    const { url, headers } = this.#servers[server]!;
    const version = "2026-07-28";
    const response = await fetch(url, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": version, "Mcp-Method": method, ...(typeof params["name"] === "string" && { "Mcp-Name": params["name"] }) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {}, ...meta } } }),
    });
    return response.text();
  }

  /** Waits until this many messages reached the agent. */
  async message(count: number) {
    await this.#until(() => this.received.length >= count, `${count} messages`);
    return this.received[count - 1]!;
  }

  async interrupted() {
    await this.#until(() => this.interrupts.length > 0, "an interrupt");
  }

  async #until(isDone: () => boolean, what: string) {
    const deadline = performance.now() + 4000;
    while (!isDone()) {
      if (performance.now() > deadline) throw new Error(`Claude Code never got ${what}`);
      await Promise.race([new Promise<void>((resolve) => this.#waiters.push(resolve)), new Promise((resolve) => setTimeout(resolve, 100))]);
    }
  }

  send(frame: Frame) {
    this.#program.send({ session_id: this.sessionId, uuid: randomUUID(), ...frame });
  }

  #echoes({ uuid, text }: Received) {
    this.send({ type: "user", uuid, isReplay: true, parent_tool_use_id: null, message: { role: "user", content: [{ type: "text", text }] } });
  }

  /** The agent begins an answer to a message. */
  takes(message: Received) {
    this.#unread.delete(message.uuid);
    this.lifecycle(message.uuid, "started");
    this.#echoes(message);
  }

  /** The agent reads a message between two steps of the answer that it already works on. */
  folds(message: Received) {
    this.#unread.delete(message.uuid);
    this.#echoes(message);
    this.lifecycle(message.uuid, "started");
  }

  lifecycle(uuid: string, state: "queued" | "started" | "completed" | "cancelled" | "discarded") {
    this.send({ type: "command_lifecycle", command_uuid: uuid, state });
  }

  init() {
    this.#listed = Promise.allSettled(Object.keys(this.#servers).map((server) => this.#request(server, "tools/list", {})));
    this.send({ type: "system", subtype: "init", model, permissionMode: "default", capabilities: ["msg_lifecycle_v1", "interrupt_receipt_v1", "interrupt_cancel_queued_v1"], tools: [], mcp_servers: [], slash_commands: [], skills: [], plugins: [], cwd: "/", apiKeySource: "none", output_style: "default" });
  }

  /** In pieces first, then once more as a whole message. */
  says(text: string) {
    this.startReply(text)();
  }

  /** Leave a text block open until the test supplies the rest of the same reply. */
  startReply(text: string) {
    const message = { id: randomUUID(), type: "message", role: "assistant", model, stop_reason: null, usage: {} };
    const stream = (event: Frame) => this.send({ type: "stream_event", parent_tool_use_id: null, event });
    const append = (words: string) => stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: words } });
    stream({ type: "message_start", message: { ...message, content: [] } });
    stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    append(text);
    return (rest = "") => {
      if (rest) append(rest);
      stream({ type: "content_block_stop", index: 0 });
      stream({ type: "message_stop" });
      this.send({ type: "assistant", parent_tool_use_id: null, message: { ...message, content: [{ type: "text", text: text + rest }] } });
    };
  }

  usesTool(id: string, { name, input }: { name: string; input: unknown } = webFetch) {
    this.send({ type: "assistant", parent_tool_use_id: null, message: { id: randomUUID(), type: "message", role: "assistant", model, content: [{ type: "tool_use", id, name, input }], stop_reason: null, usage: {} } });
  }

  toolEnds(id: string) {
    this.send({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "done" }] } });
  }

  /** Resolves with the decision, or never when the request is taken back. */
  asks(id: string, { name, input } = webFetch) {
    const requestId = `ask-${id}`;
    this.send({ type: "control_request", request_id: requestId, request: { subtype: "can_use_tool", tool_name: name, tool_use_id: id, input, permission_suggestions: [] } });
    return new Promise<Frame>((resolve) => this.#answers.set(requestId, resolve));
  }

  takesBackRequest(id: string) {
    this.send({ type: "control_cancel_request", request_id: `ask-${id}` });
  }

  /** The end of one answer. Claude Code names every message that it answered, and counts models from the start of the program. */
  result(messages: Received[], tokens: number, change: Frame = {}, state: "completed" | "cancelled" = "completed") {
    this.#total += tokens;
    const uuids = messages.map(({ uuid }) => uuid);
    const [first, ...folded] = uuids;
    for (const uuid of folded) this.lifecycle(uuid, "completed");
    this.send({
      type: "result", subtype: "success", is_error: false, num_turns: 1, result: "", stop_reason: "end_turn", duration_ms: 1, duration_api_ms: 1, permission_denials: [],
      user_message_uuid: uuids.at(-1), user_message_uuids: uuids,
      total_cost_usd: this.#total / 1_000_000,
      usage: { input_tokens: tokens, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      modelUsage: { [model]: { inputTokens: this.#total, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, webSearchRequests: 0, costUSD: this.#total / 1_000_000, contextWindow: 200_000, maxOutputTokens: 32_000 } },
      ...change,
    });
    this.lifecycle(first!, state);
  }

  aborted(messages: Received[], tokens: number) {
    this.result(messages, tokens, { subtype: "error_during_execution", is_error: true, stop_reason: null, terminal_reason: "aborted_tools", errors: [] }, "cancelled");
  }

  /** Its own tries are used up, as on 28 December 2026 behind a connection that was cut. Before this it says nothing. */
  losesConnection(messages: Received[], tokens = 0) {
    const text = "API Error: Connection dropped (ECONNRESET). Check your network, then try again.";
    this.send({ type: "assistant", parent_tool_use_id: null, error: "server_error", isApiErrorMessage: true, message: { id: randomUUID(), type: "message", role: "assistant", model: "<synthetic>", content: [{ type: "text", text }], stop_reason: "stop_sequence", usage: {} } });
    this.result(messages, tokens, { is_error: true, result: text, terminal_reason: "api_error" });
    this.idle();
  }

  /** What it tells about the subscription during a turn. `utilization` goes from 0 to 1. */
  limits(windows: Record<string, { utilization: number; resetsAt: number; status?: string }>) {
    const [rateLimitType] = Object.keys(windows);
    this.send({ type: "rate_limit_event", rate_limit_info: { status: windows[rateLimitType!]!.status ?? "allowed", rateLimitType, resetsAt: windows[rateLimitType!]!.resetsAt, unifiedWindows: windows } });
  }

  /** Only when no message is left. */
  idle() {
    this.send({ type: "system", subtype: "session_state_changed", state: "idle" });
  }

  crash() {
    this.#program.end();
  }
}
