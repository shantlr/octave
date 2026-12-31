import type { AgentQuota, Decision, UndeliveredAttachment } from "@octave/contracts";
import type { AgentRun, AgentTool } from "./agent.ts";
import { isSteerMessage, type SteerableMessage } from "./steering.ts";

/** What Octave tells the background process of an agent, on This Mac and on a runner. */
export type RunCommand =
  | { type: "steer"; id: string; text: string }
  /** The message never left Octave, so it comes back. The process says so, because only it numbers what happens. */
  | { type: "return"; id: string; undelivered?: UndeliveredAttachment }
  | { type: "answer"; id: string; decision: Decision }
  | { type: "auto"; auto: boolean };

export type Approvals = { scope: string; commands: string[] };

/** What the background process says. */
export type RunOutput =
  | { type: "approvals"; approvals: Approvals }
  | { type: "message"; message: SteerableMessage }
  /**
   * The worker ended before the work did. `isUnsent` when the prompt never left Octave. `account` when the agent did not
   * confirm its account in time, although its provider can be reached. `at` in milliseconds.
   */
  | { type: "lost"; how: "ended" | "exited" | "account"; at?: number; isUnsent?: true }
  /** Written before the answer goes to the agent, so nobody takes a tool that may have run for one that still waited. */
  | { type: "answered"; requestId: string }
  /** What the next worker goes on with. */
  | { type: "continues"; session: string; done: string[]; cutOff: string[] }
  /** The message has just left for the agent. Missing in the journal of an older version. */
  | { type: "sent" }
  | { type: "quota"; quota: AgentQuota }
  | { type: "offered"; name: string }
  | { type: "call"; name: string; input: unknown };

export type ToolReply = ReturnType<AgentTool["call"]>;

interface Listener {
  receive: (message: SteerableMessage) => void;
  /** The agent waits for the result. */
  call: (tool: AgentTool | undefined, input: unknown, id: number) => ToolReply;
}

/** Follows one run through its journal, from the beginning. What Octave knew before a restart is only restored. */
export class OutputReader {
  readonly #run: AgentRun;
  readonly #tools: AgentTool[];
  readonly #listener: Listener;
  /** Messages without a verdict. */
  readonly pending: Set<string>;

  constructor(run: AgentRun, listener: Listener) {
    this.#run = run;
    this.#listener = listener;
    this.#tools = toolsOf(run);
    this.pending = new Set(run.resume?.pending);
  }

  message(message: SteerableMessage) {
    const { resume } = this.#run;
    const isUnsettled = isSteerMessage(message) && this.pending.has(message.submissionId);
    if (!isUnsettled && "sequence" in message && message.sequence <= (resume?.sequence ?? 0)) {
      resume?.restore(message);
      return;
    }
    if (isSteerMessage(message)) this.pending.delete(message.submissionId);
    this.#listener.receive(message);
  }

  /** Only for a question without an answer. */
  answer(id: number, question: Extract<RunOutput, { type: "call" | "offered" }>): ToolReply {
    const tool = this.#tools.find(({ name }) => name === question.name);
    if (question.type === "call") return this.#listener.call(tool, question.input, id);
    tool?.onOffered();
    return unavailable;
  }
}

/** Nobody reads it for an offer, but each question gets an answer. */
const unavailable: ToolReply = { text: "Unavailable", isError: true };

export const callTool = (tool: AgentTool | undefined, input: unknown): ToolReply => tool?.call(input) ?? unavailable;

export const toolsOf = ({ tool, coordinationTool, historyTools = [], studioTool }: AgentRun) =>
  [tool, coordinationTool, ...historyTools, studioTool].filter((one) => one !== undefined);

/** What can be stored or sent. The functions of the tools stay in the core. */
export function withoutTools(run: AgentRun): AgentRun {
  const { tool: _tool, coordinationTool: _coordination, historyTools: _history, studioTool: _studio, resume: _resume, ...rest } = run;
  return rest;
}

/** What Octave sends over the connection to a run on a runner, one JSON value per line. Each can be sent again after a lost connection. */
export type ToRun =
  /** Always first: the last output that Octave has. */
  | { type: "from"; after: number }
  | Extract<RunCommand, { type: "steer" | "return" | "answer" }>
  /** Of a tool that the agent called. */
  | { type: "result"; id: number; result: ToolReply }
  | { type: "cancel" }
  /** Octave has read everything, or gives the run up. Nothing of it stays on the runner. */
  | { type: "close" };

export type FromRun =
  /** `isAnswered` when a question of the agent has its result. */
  | { type: "output"; id: number; body: RunOutput; isAnswered: boolean }
  /** There will be no other output. */
  | { type: "done" }
  /** Nothing of the run is left on the runner. */
  | { type: "removed" }
  | { type: "alive" };
