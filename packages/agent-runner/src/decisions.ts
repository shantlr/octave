import type { Decision } from "@octave/contracts";
import type { AgentTool, SteerableMessage, ToolReply } from "@octave/core";

const longestQuestion = 4000;

/**
 * The questions of an agent that nobody watches. It cannot ask for a permission there, so it asks with a tool and waits in its turn,
 * for any time. A message that comes meanwhile is no answer, and the agent reads it after the tool.
 */
export class Decisions {
  readonly #open = new Map<string, (reply: ToolReply) => void>();
  readonly #runId: string;
  readonly #send: (message: SteerableMessage) => void;
  #count = 0;

  constructor(runId: string, send: (message: SteerableMessage) => void) {
    this.#runId = runId;
    this.#send = send;
  }

  get tool(): AgentTool {
    const tool: AgentTool = {
      name: "request_decision",
      title: "Request decision",
      description: "When user approval is required, ask a yes/no question here. Wait for the answer. A denial must be respected. This does not change sandbox permissions.",
      inputSchema: { type: "object", properties: { question: { type: "string" } }, required: ["question"], additionalProperties: false },
      onOffered() {},
      call: () => ({ text: "Ask a question of at most 4000 characters.", isError: true }),
    };
    const { call } = tool;
    return Object.assign(tool, { call: (input: unknown) => this.#ask(input) ?? call(input) });
  }

  #ask(input: unknown) {
    const question = (input as { question?: unknown } | null)?.question;
    if (typeof question !== "string" || !question.trim() || question.length > longestQuestion) return undefined;
    const requestId = `${this.#runId}-decision-${++this.#count}`;
    const { promise, resolve } = Promise.withResolvers<ToolReply>();
    this.#open.set(requestId, resolve);
    this.#send({ type: "permission", sequence: 0, requestId, title: "Remote agent requests approval", detail: question });
    return promise;
  }

  /** Returns whether the question was one of these. */
  answer(requestId: string, decision: Decision) {
    const resolve = this.#open.get(requestId);
    if (!resolve) return false;
    this.#open.delete(requestId);
    resolve(decision === "deny" ? { text: "Denied", isError: true } : { text: "Approved", isError: false });
    return true;
  }

  expireAll() {
    for (const [requestId, resolve] of this.#open) {
      this.#send({ type: "request-expired", sequence: 0, requestId });
      resolve({ text: "Stopped before an answer.", isError: true });
    }
    this.#open.clear();
  }
}
