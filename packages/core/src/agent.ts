import type { Decision } from "@octave/contracts";

/** Messages of one connection are numbered from 1 without gaps. */
export type AgentMessage =
  | { type: "text"; sequence: number; text: string }
  | { type: "permission"; sequence: number; requestId: string; title: string; detail: string }
  | { type: "completed"; sequence: number }
  | { type: "disconnected" };

export interface AgentConnection {
  answer(requestId: string, decision: Decision): void;
  close(): void;
}

export interface AgentRun {
  runId: string;
  submissionId: string;
  prompt: string;
}

/**
 * The seam for recorded sessions and live adapters.
 * `onMessage` is never called before `connect` returns.
 */
export interface AgentConnector {
  connect(run: AgentRun, onMessage: (message: AgentMessage) => void): AgentConnection;
}

export type Step =
  | { type: "text"; text: string }
  | { type: "permission"; title: string; detail: string; allowed: Step[]; denied: Step[] }
  | { type: "completed" }
  | { type: "disconnected" };

export interface ScriptedAgentOptions {
  script: (run: AgentRun) => Step[];
  /** Milliseconds between steps. Without it, each step waits for `deliver`. */
  stepDelay?: number;
}

interface LiveScript {
  runId: string;
  steps: Step[];
  sequence: number;
  waitingFor: { requestId: string; allowed: Step[]; denied: Step[] } | undefined;
  last: AgentMessage | undefined;
  open: boolean;
  timer: NodeJS.Timeout | undefined;
  onMessage: (message: AgentMessage) => void;
}

/** Leaves time to look at a request before the script drops the connection under it. */
const disconnectDelayFactor = 20;

/** A disconnect is the one thing that can happen while a request is open. */
function canContinue(script: LiveScript) {
  return !script.waitingFor || script.steps[0]?.type === "disconnected";
}

/** Plays a script. It has no tools, shell or network, so an answer can never cause an effect. */
export class ScriptedAgent implements AgentConnector {
  readonly #options: ScriptedAgentOptions;
  readonly #scripts = new Map<string, LiveScript>();
  readonly stats = { connections: 0, answers: 0 };

  constructor(options: ScriptedAgentOptions) {
    this.#options = options;
  }

  connect(run: AgentRun, onMessage: (message: AgentMessage) => void): AgentConnection {
    this.stats.connections += 1;
    const script: LiveScript = {
      runId: run.runId,
      steps: this.#options.script(run),
      sequence: 0,
      waitingFor: undefined,
      last: undefined,
      open: true,
      timer: undefined,
      onMessage,
    };
    this.#scripts.set(run.runId, script);
    this.#schedule(script);

    return {
      answer: (requestId, decision) => {
        if (script.waitingFor?.requestId !== requestId) return;
        this.stats.answers += 1;
        script.steps = script.waitingFor[decision === "allow" ? "allowed" : "denied"];
        script.waitingFor = undefined;
        clearTimeout(script.timer);
        this.#schedule(script);
      },
      close: () => this.#stop(script),
    };
  }

  /** Sends the next step now. */
  deliver(runId: string) {
    const script = this.#find(runId);
    if (!script.open) throw new Error("The scripted agent is disconnected");
    if (!canContinue(script)) throw new Error("The scripted agent waits for an answer");
    this.#play(script);
  }

  /** Drops the connection, wherever the script is. */
  disconnect(runId: string) {
    const script = this.#find(runId);
    this.#stop(script);
    script.onMessage({ type: "disconnected" });
  }

  /** Sends the last message again with its old sequence, also after a disconnect. */
  replayLast(runId: string) {
    const { last, onMessage } = this.#find(runId);
    if (!last) throw new Error("The scripted agent has not sent anything yet");
    onMessage(last);
  }

  #find(runId: string) {
    const script = this.#scripts.get(runId);
    if (!script) throw new Error("The scripted agent has no such run");
    return script;
  }

  #stop(script: LiveScript) {
    script.open = false;
    clearTimeout(script.timer);
  }

  #schedule(script: LiveScript) {
    if (this.#options.stepDelay === undefined || !script.open || !canContinue(script) || script.steps.length === 0) return;
    const delay = this.#options.stepDelay * (script.waitingFor ? disconnectDelayFactor : 1);
    script.timer = setTimeout(() => {
      this.#play(script);
      this.#schedule(script);
    }, delay);
  }

  #play(script: LiveScript) {
    const step = script.steps.shift();
    if (!step) throw new Error("The script is over");
    if (step.type === "disconnected") {
      this.disconnect(script.runId);
      return;
    }
    const sequence = ++script.sequence;
    let message: AgentMessage;
    if (step.type === "permission") {
      const requestId = `${script.runId}-permission-${sequence}`;
      script.waitingFor = { requestId, allowed: [...step.allowed], denied: [...step.denied] };
      message = { type: "permission", sequence, requestId, title: step.title, detail: step.detail };
    } else if (step.type === "text") {
      message = { type: "text", sequence, text: step.text };
    } else {
      message = { type: "completed", sequence };
    }
    script.last = message;
    script.onMessage(message);
  }
}
