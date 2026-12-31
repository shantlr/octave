import { readFileSync } from "node:fs";
import { join } from "node:path";
import { agent, methods, ndJsonStream, PROTOCOL_VERSION, type RequestError, type AgentContext, type QuotaPool, type SessionUpdate } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { AgentMessage, AgentRun } from "@octave/core";
import type { Adapter } from "../src/adapter.ts";
import { readRecording } from "../src/recording.ts";

// Keep assertion deadlines on real time when a test pauses the session clock.
const { setTimeout: startDeadline, clearTimeout: cancelDeadline } = globalThis;

/** Resolve on delivery, including messages received before the test started waiting. */
export function messageLog<Message extends { type: string }>() {
  const messages: Message[] = [];
  const pending = new Set<(message: Message) => void>();
  function receive(message: Message) {
    messages.push(message);
    for (const notify of pending) notify(message);
  }
  function waitFor(timeout: number, ...types: Message["type"][]) {
    const found = messages.find(message => types.includes(message.type));
    if (found) return Promise.resolve(found);
    return new Promise<Message>((resolve, reject) => {
      const notify = (message: Message) => {
        if (!types.includes(message.type)) return;
        pending.delete(notify);
        cancelDeadline(timer);
        resolve(message);
      };
      const timer = startDeadline(() => {
        pending.delete(notify);
        reject(new Error(`No message of type ${types.join(" or ")} within ${timeout}ms`));
      }, timeout);
      pending.add(notify);
    });
  }
  return { messages, receive, waitFor };
}

export const recording = (name: string) => readRecording(readFileSync(join(import.meta.dirname, "..", "recordings", `${name}.jsonl`), "utf8"));

export const run = (change: Partial<AgentRun> = {}): AgentRun => ({
  runId: "run-1",
  discussionId: "discussion-1",
  submissionId: "submission-1",
  prompt: "Hello",
  origin: "user",
  selection: { backendId: "claude-code", modelId: "small", thinkingId: null },
  session: { id: "session-row", providerSessionId: null },
  handoff: null,
  ...change,
});

export const textOf = (messages: AgentMessage[]) => messages.map((message) => (message.type === "text" ? message.text : "")).join("");
export const typesOf = (messages: AgentMessage[]) => messages.map(({ type }) => type).filter((type, index, all) => type !== "text" || all[index - 1] !== "text");

const models = [
  { value: "small", name: "Small", _meta: { jetbrains: { air: { reasoningEfforts: { values: ["low"] } } } } },
  { value: "large", name: "Large", _meta: { jetbrains: { air: { reasoningEfforts: { values: ["low", "high"] } } } } },
  { value: "plain", name: "Plain" },
];

export interface FakeBehavior {
  /** What the backend says about the account. Undefined stays silent. */
  identity?: string | undefined;
  /** Milliseconds until it says so, after its answer. */
  identityDelay?: number;
  /** Says exactly this about the account, instead of `identity`. */
  accountStatus?: { value: unknown };
  /** Answers the question about the account with an error. */
  refusesAccount?: RequestError;
  /** Runs for each message. The turn ends when it returns, unless it returns "open". */
  onPrompt?: (turn: FakeTurn) => Promise<unknown> | unknown;
  /** Runs for each later message, before the answer that says it was read. Sends nothing by itself. */
  onSteer?: (turn: FakeTurn) => Promise<unknown> | unknown;
  onCancel?: (turn: FakeTurn) => void;
  onMode?: () => Promise<boolean>;
  onResume?: () => void;
  /** Before a new session. Can throw. */
  onOpen?: () => void;
  /** Uses this model, whatever Octave asks for. */
  forcedModel?: string;
  pools?: { poolId: string; state: string }[];
  /** Answers the question about the quota instead of `pools`. Can throw. */
  onQuota?: (client: AgentContext) => Promise<QuotaPool[]> | QuotaPool[];
  /** Never answers the first message. */
  isStuck?: boolean;
  /** Says that it can reach tools over the same connection. */
  carriesTools?: boolean;
  /** What it offers the person when a session opens. Without it, it does not say. */
  commands?: string[];
}

export interface FakeTurn {
  text: string;
  update(update: SessionUpdate, sessionId?: string): Promise<void>;
  say(text: string, messageId?: string): Promise<void>;
  end(stopReason?: string, more?: object): Promise<void>;
  /** The agent changes its model by itself. */
  useModel(model: string): Promise<void>;
  client: AgentContext;
}

/** An adapter inside the test, with the real protocol over real bytes, and no process. */
export function fakeAdapter({ identity, identityDelay, accountStatus, refusesAccount, onPrompt, onSteer, onCancel, onResume, onOpen, onMode, forcedModel, pools = [], onQuota, isStuck, carriesTools, commands }: FakeBehavior = {}) {
  const calls: { method: string; params: unknown }[] = [];
  const up = new TransformStream<Uint8Array, Uint8Array>();
  const down = new TransformStream<Uint8Array, Uint8Array>();
  const exited = Promise.withResolvers<"exited">();
  let turn: FakeTurn | undefined;
  const makeTurn = (client: AgentContext, text: string): FakeTurn => {
    const update: FakeTurn["update"] = (change, sessionId = "session-1") => client.notify(methods.client.session.update, { sessionId, update: change });
    return {
      text,
      client,
      update,
      useModel: (model) => update({ sessionUpdate: "config_option_update", configOptions: options([{ configId: "model", value: model }]) }),
      say: (content, messageId = "message-1") => update({ sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text: content } }),
      end: (stopReason = "end_turn", more = {}) => update({ sessionUpdate: "state_update", state: "idle", stopReason, ...more } as SessionUpdate),
    };
  };
  const options = (given: { configId: string; value?: unknown }[] = []) => {
    const value = (id: string, fallback: string) => (given.find(({ configId }) => configId === id)?.value as string | undefined) ?? fallback;
    return [
      { configId: "model", name: "Model", type: "select" as const, currentValue: forcedModel ?? value("model", "small"), options: models },
      { configId: "effort", name: "Effort", type: "select" as const, currentValue: value("effort", "low"), options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] },
      { configId: "mode", name: "Mode", type: "select" as const, currentValue: value("mode", "auto"), options: [{ value: "default", name: "Manual" }, { value: "auto", name: "Auto" }, { value: "read-only", name: "Read only" }, { value: "acceptEdits", name: "Accept edits" }, { value: "agent", name: "Auto review" }, { value: "workspace-write", name: "Workspace access" }] },
    ];
  };
  const offers = commands && { availableCommands: commands.map((name) => ({ type: "command" as const, name, description: "" })) };
  const log = (method: string, params: unknown) => calls.push({ method, params });

  const connection = agent({ name: "fake" })
    .onRequest(methods.agent.initialize, async ({ params }) => {
      log("initialize", params);
      if (isStuck) await new Promise(() => {});
      return { protocolVersion: PROTOCOL_VERSION, info: { name: "fake", version: "1.2.3" }, ...(carriesTools && { capabilities: { session: { mcp: { acp: {} } } } }) };
    })
    .onRequest(methods.agent.auth.status, async ({ client }) => {
      if (refusesAccount) throw refusesAccount;
      const tell = () => client.notify("_auth/status_update", { authStatus: accountStatus ? accountStatus.value : { kind: identity } });
      if (identityDelay !== undefined) setTimeout(() => void tell().catch(() => {}), identityDelay);
      else if (identity !== undefined || accountStatus) await tell();
      return { state: "authenticated" };
    })
    .onRequest(methods.agent.session.options, ({ params }) => (log("options", params), { configOptions: options() }))
    .onRequest(methods.agent.session.new, ({ params }) => (log("new", params), onOpen?.(), { sessionId: "session-1", configOptions: options(params.configOptions as never), ...offers }))
    .onRequest(methods.agent.session.resume, ({ params }) => (log("resume", params), onResume?.(), { configOptions: options(params.configOptions as never), ...offers }))
    .onRequest(methods.agent.session.setConfigOption, async ({ params }) => {
      log("mode", params);
      return { configOptions: options(await onMode?.() ? [params] : []) };
    })
    .onRequest(methods.agent.session.setTitle, ({ params }) => (log("title", params), { title: params.title }))
    .onRequest(methods.agent.quota.status, async ({ client }) => ({ pools: onQuota ? await onQuota(client) : pools.map((pool) => ({ ...pool, meters: [] })) }))
    .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
      log("prompt", params);
      const [block] = params.prompt;
      const isLater = turn !== undefined;
      const current = (turn = makeTurn(client, block && "text" in block ? String(block.text) : ""));
      if (isLater && onSteer) {
        await onSteer(current);
        return { messageId: "later-message" };
      }
      void (async () => {
        await current.update({ sessionUpdate: "state_update", state: "running" });
        if ((await onPrompt?.(current)) !== "open") await current.end();
      })().catch(() => {});
      return { messageId: "user-message" };
    })
    .onNotification(methods.agent.session.cancel, () => {
      log("cancel", {});
      if (onCancel) onCancel(turn!);
      else void turn?.end("cancelled");
    })
    .connect(ndJsonStream(down.writable, up.readable));

  const stop = async () => {
    connection.close();
    exited.resolve("exited");
  };
  const adapter: Adapter = { stream: ndJsonStream(up.writable, down.readable), pid: undefined, exited: exited.promise, stop };
  return { adapter, calls, crash: () => void stop(), prompts: () => calls.filter(({ method }) => method === "prompt").length };
}
