import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AccountProblem, Attachment, BackgroundCheck, AgentCatalog, AgentSelection, Decision, RunFailure, RunOutage, RunPause, RunnerSetupIssue, AgentStartError, RunUsage, SessionInventory, UndeliveredAttachment, UsageSource } from "@octave/contracts";
import { sampleDraft } from "./brief/sample.ts";
import { sampleCatalog } from "./sample-catalog.ts";
import type { SteerableConnection, SteerableMessage, SteerUpdate } from "./steering.ts";

/**
 * What it means when a tool was cut off.
 * - `none`: it only reads, so it can run again.
 * - `local`: whatever it left can be seen on this computer, and it can run again.
 * - `unknown`: it could have done something elsewhere, or something that must not happen twice.
 */
export type ToolEffect = "none" | "local" | "unknown";

/** Messages of one connection are numbered from 1 without gaps. `completed`, `cancelled`, `failed` and `paused` are final. */
export type AgentMessage =
  /**
   * The backend's own ID for this session. It stays in the core and never reaches a window.
   * Can repeat within a run. `effective` is what the backend really uses, as far as it says.
   */
  | { type: "session"; sequence: number; providerSessionId: string; effective: { modelId: string | null; thinkingId: string | null } | null }
  /** What the session gives its agent. Sent again when that changes. */
  | { type: "inventory"; sequence: number; inventory: SessionInventory }
  | { type: "text"; sequence: number; text: string; startsMessage?: boolean }
  | { type: "activity"; input?: string; atMs?: number; detail?: string; check?: BackgroundCheck; sequence: number; activityId: string; /** The backend's own name for it. */ tool: string; title: string; status: "running" | "completed" | "failed"; effect?: ToolEffect }
  | { type: "usage"; sequence: number; usage: RunUsage }
  /** Something only this backend has, such as a plan or a subagent, in the backend's own form. Bounded, but not checked for private text. */
  | { type: "native"; sequence: number; name: string; payload: unknown }
  | { type: "permission"; canAllowSession?: boolean; /** It would run without the sandbox of its agent. */ outsideSandbox?: boolean; sequence: number; requestId: string; title: string; detail: string; /** The tool that waits for it. */ activityId?: string }
  /** The agent no longer waits for this answer. */
  | { type: "request-expired"; sequence: number; requestId: string }
  /** Octave refused this by itself. Nobody was asked, so there is nothing to answer. */
  | { type: "blocked"; activityId?: string; sequence: number; requestId: string; title: string }
  /** Whether the agent reaches its provider and confirms its account. `continues` when another program went on with the same work. */
  | { type: "connection"; sequence: number; state: RunOutage["state"] | "connected"; continues?: true }
  | { type: "completed"; sequence: number }
  /** Final. The work ended early, and going on by itself is not safe. */
  | { type: "paused"; sequence: number; pause: RunPause }
  /** `isUnsent` when the prompt never left Octave. Without it, nobody knows. */
  | { type: "cancelled"; sequence: number; isUnsent?: true }
  | { type: "failed"; sequence: number; code: RunFailure; accountProblem?: AccountProblem; undelivered?: UndeliveredAttachment; runnerSetup?: RunnerSetupIssue; startError?: AgentStartError; isUnsent?: true }
  | { type: "disconnected" };

export interface AgentConnection {
  waitsForRemoteStop?: boolean;
  /** It takes no messages while the agent works, so they wait in Octave until the reply is finished. */
  queuesMessages?: boolean;
  /** Without it, the run counts as a sample. Only `live` runs are ever priced. */
  source?: UsageSource;
  setAutoPermissions?(auto: boolean): Promise<boolean>;
  answer(requestId: string, decision: Decision): void;
  /** Asks the agent to stop. The connection confirms with `cancelled`, or with another final message that came first. */
  cancel(): void;
  /** Drop the observer on core shutdown. Only independent connections can outlive it. */
  detach?: (() => void) | undefined;
  close(): void;
  /** The program that it started. Missing without one, and until it runs. */
  readonly processId?: number | undefined;
  /** Resolves some time after `close`, when that program is gone. Missing without one. */
  readonly ended?: Promise<void>;
}

/** Where an agent may change files. It comes from the core, which has just looked at it, and never from a window. */
export interface AgentWorkspace {
  /** The checkout. */
  path: string;
  /** What Git writes outside of the checkout for a commit. A sandbox has to allow it. */
  gitFolders: string[];
  autoPermissions?: boolean;
}

/**
 * A tool of Octave that one run offers to its agent. The core answers every call, so an adapter only carries it. It can
 * neither reach files nor allow anything, which is why an agent may use it without a question.
 */
export interface AgentTool {
  readOnly?: boolean;
  name: string;
  title: string;
  description: string;
  /** A JSON schema of an object. */
  inputSchema: Record<string, unknown>;
  /** The agent was told about the tool. Without this call, nobody knows whether it had one. */
  onOffered(): void;
  /** `input` comes from a model, so nothing about it is known. May not throw. */
  call(input: unknown): { text: string; isError: boolean; image?: { type: "image"; mimeType: string; data: string } };
}

/** The adapter's own form of a handoff. It has no place for decisions, so the core puts the finished handoff into `AgentRun.prompt` instead. */
export interface AgentHandoff {
  messages: { role: "user" | "agent"; text: string }[];
  /** Older messages were left out. */
  isTruncated: boolean;
}

export interface AgentRun {
  connectionId?: string;
  resume?: { sequence: number; pending: string[]; restore(message: SteerableMessage): void };
  runId: string;
  discussionId: string;
  submissionId: string;
  /** The files of the message itself, for a runner. `prompt` can also name files of earlier messages. */
  attachments?: Attachment[];
  /** What the agent reads. When a new session joins an existing discussion, the handoff comes before the user's message. */
  prompt: string;
  titleMode?: "first" | "refine";
  titleInstruction?: string;
  /** What the person changed in the brief file after the agent did. The file alone does not say whose words are whose. */
  briefEdit?: string;
  /** The mockups of the discussion, and which of them are still in consideration. */
  studioNote?: string;
  threadBase?: import("@octave/contracts").Brief;
  /** `scenario` is sample data. It must never reach a live backend, whatever the selection says. */
  origin: "user" | "scenario";
  selection: AgentSelection;
  /** Without a provider session there is nothing to resume, and the connector starts a new one. */
  session: { id: string; providerSessionId: string | null };
  /** Always `null` from the core, so that no adapter adds a second handoff to the one in `prompt`. */
  handoff: AgentHandoff | null;
  /** Private writable discussion folder, separate from implementation checkouts. */
  brainstormFolder?: string;
  /** Attached repositories for read-only research. Home project paths come first. */
  researchRoots?: string[];
  homeRootCount?: number;
  /** Only for an implementation. */
  workspace?: AgentWorkspace;
  /** Ends with the connection. An adapter that cannot offer it runs without it, and says nothing. */
  tool?: AgentTool;
  /** Further tools besides `tool`: for the history, and for the message of a squash. */
  historyTools?: AgentTool[];
  coordinationTool?: AgentTool;
  /** Only for a discussion with a Studio. */
  studioTool?: AgentTool;
  /** The most tokens that an isolated request may use, as far as the adapter can estimate them. */
  tokenLimit?: number;
  /** A scheduled turn uses read-only research and never remembers approvals. */
  octie?: true;
  octieRemoteRoots?:string[];
}

export interface Survivor {
  /** Resolves when neither the agent nor whoever watches it is left. `finished` when it saved everything that it had to say. */
  ended: Promise<"finished" | "gone">;
  /** Tells it to stop, and returns false when it cannot be told. */
  cancel(): boolean;
  /** Stops watching. */
  close(): void;
}

/**
 * The seam for recorded sessions and live adapters.
 * `onMessage` is never called before `connect` returns.
 */
export interface AgentConnector {
  /** Returns the existing request for reattachment. Never starts or resends a prompt. Throws when somebody is there who cannot be trusted. */
  resume?(connectionId: string): AgentRun | undefined;
  /**
   * For an agent that could not be reattached: watches whether it still works, and touches nothing. Undefined when there is none.
   * Without this method, nobody can tell, and its discussion stays closed to other agents.
   */
  survivor?(connectionId: string): Survivor | undefined;
  readonly catalog: AgentCatalog;
  onCatalogChange(listener: (catalog: AgentCatalog) => void): void;
  /** Called once at startup with the last known catalog. Must not start a process. */
  restoreCatalog(cached: AgentCatalog): void;
  /**
   * Called when the user opens an agent choice, never at startup. Sends no prompt, and may rely on a recent answer. With `force`,
   * the user asked for a check, and every agent has to answer anew. A promise resolves when every agent has answered.
   */
  refreshCatalog(force?: boolean): void | Promise<void>;
  connect(run: AgentRun, onMessage: (message: AgentMessage) => void): AgentConnection;
  /** Used instead of `connect` where it exists. Without it, nobody can write while the agent works. */
  connectSteerable?(run: AgentRun, onMessage: (message: SteerableMessage) => void): SteerableConnection;
  /** Whether runs of this backend can offer an `AgentTool`. Without this method, none can. */
  offersTool?(backendId: string): boolean;
  /** User-requested handoffs can research in a separate read-only session. */
  canResearchDraft?(backendId: string): boolean;
  connectDraft?(run: AgentRun, onMessage: (message: AgentMessage) => void): AgentConnection;
  /** Whether this backend can be started so that its model is offered no tool at all. Asking a model not to use them is not enough. */
  canIsolate?(backendId: string): boolean;
  /**
   * One request without tools, files or a stored session, apart from everything else in its discussion. Throws for a backend
   * that cannot do that. Background memory requires this guarantee.
   */
  connectIsolated?(run: AgentRun, onMessage: (message: AgentMessage) => void): AgentConnection;
}

export type Step =
  | { type:"usage"; usage:RunUsage }
  | { type: "text"; text: string }
  | { type: "permission"; title: string; detail: string; allowed: Step[]; denied: Step[] }
  /** Uses the tool that Octave offered. `input` gets everything the agent has read so far, the prompt first. */
  | { type: "tool"; input: (read: string[]) => unknown }
  /** Written into the folder of the discussion, as an agent does with its own tools. The paths belong to the script, and never to a message. */
  | { type: "files"; files: Record<string, string> }
  | { type: "completed" }
  | { type: "failed"; code: RunFailure }
  | { type: "disconnected" };

export interface ScriptedAgentOptions {
  script: (run: AgentRun) => Step[];
  /** Milliseconds between steps. Without it, each step waits for `deliver`. */
  stepDelay?: number;
  /** Takes the tool of a run, as an agent that supports it does. */
  usesTool?: boolean;
}

interface LiveScript {
  runId: string;
  run: AgentRun;
  steps: Step[];
  sequence: number;
  waitingFor: { requestId: string; allowed: Step[]; denied: Step[] } | undefined;
  last: SteerableMessage | undefined;
  /** Messages that came during the script. Without a verdict, they wait for the next step. */
  steers: Map<string, { text: string; verdict: SteerUpdate["type"] | undefined }>;
  open: boolean;
  timer: NodeJS.Timeout | undefined;
  onMessage: (message: SteerableMessage) => void;
}

/** Leaves time to look at a request before the script drops the connection under it. */
const disconnectDelayFactor = 20;

const unread = ({ steers }: LiveScript) => [...steers].filter(([, { verdict }]) => verdict === undefined);

/** A disconnect is the one thing that can happen while a request is open. */
function canContinue(script: LiveScript) {
  return !script.waitingFor || script.steps[0]?.type === "disconnected";
}

/** Plays a script. It has no shell or network, and writes only the sample files of its script. An answer can never cause an effect. */
export class ScriptedAgent implements AgentConnector {
  readonly #options: ScriptedAgentOptions;
  readonly #scripts = new Map<string, LiveScript>();
  readonly stats = { connections: 0, answers: 0, cancellations: 0 };
  #catalog = sampleCatalog;
  #onCatalogChange: (catalog: AgentCatalog) => void = () => {};
  #nextDraft: Step[] | undefined;
  /** What the last isolated request was given. */
  lastDraftRun: string | undefined;
  lastDraftPrompt: string | undefined;
  /** What Octave answered to each use of its tool. */
  readonly toolReplies: (ReturnType<AgentTool["call"]> | undefined)[] = [];

  constructor(options: ScriptedAgentOptions) {
    this.#options = options;
  }

  get catalog() {
    return this.#catalog;
  }

  onCatalogChange(listener: (catalog: AgentCatalog) => void) {
    this.#onCatalogChange = listener;
  }

  /** The sample catalog is part of the build. */
  restoreCatalog() {}
  refreshCatalog() {}

  /** Makes a sample backend come or go, as an update or a sign-out would. */
  setAvailable(backendId: string, isAvailable: boolean) {
    const availability = isAvailable ? ({ status: "available" } as const) : ({ status: "unavailable", reason: "signed-out" } as const);
    this.#catalog = { backends: this.#catalog.backends.map((backend) => (backend.id === backendId ? { ...backend, availability } : backend)) };
    this.#onCatalogChange(this.#catalog);
  }

  connect(run: AgentRun, onMessage: (message: AgentMessage) => void): AgentConnection {
    return this.connectSteerable(run, onMessage as (message: SteerableMessage) => void);
  }

  connectSteerable(run: AgentRun, onMessage: (message: SteerableMessage) => void): SteerableConnection {
    return this.#open(run, this.#options.script(run), onMessage);
  }

  offersTool() {
    return this.#options.usesTool === true;
  }

  /** One of the samples cannot, so a window has both cases. */
  canIsolate(backendId: string) {
    return backendId === "sample";
  }

  connectIsolated(run: AgentRun, onMessage: (message: AgentMessage) => void): AgentConnection {
    if (!this.canIsolate(run.selection.backendId)) throw new Error("This sample cannot work without tools");
    this.lastDraftRun = run.runId;
    this.lastDraftPrompt = run.prompt;
    const steps = this.#nextDraft ?? [{ type: "text", text: sampleDraft(run.prompt) }, { type: "completed" }];
    this.#nextDraft = undefined;
    return this.#open(run, steps, onMessage as (message: SteerableMessage) => void);
  }

  /** Replaces the answer to the next isolated request, to test what an agent can do wrong. */
  setOctieSteps(runId:string,steps:Step[]) {
    const script=this.#scripts.get(runId);
    if (!script?.run.octie || script.sequence || !script.open) throw new Error("Expected an unstarted Octie script");
    script.steps=steps;
  }

  setNextDraft(steps: Step[]) {
    this.#nextDraft = steps;
  }

  #open(run: AgentRun, steps: Step[], onMessage: (message: SteerableMessage) => void): SteerableConnection {
    this.stats.connections += 1;
    const script: LiveScript = {
      runId: run.runId,
      run,
      steps,
      sequence: 0,
      waitingFor: undefined,
      last: undefined,
      steers: new Map(),
      open: true,
      timer: undefined,
      onMessage,
    };
    this.#scripts.set(run.runId, script);
    if (this.#options.usesTool) run.tool?.onOffered();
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
      cancel: () => {
        if (!script.open) return;
        this.stats.cancellations += 1;
        this.#stop(script);
        this.#settle(script, "steer-returned");
        script.last = { type: "cancelled", sequence: ++script.sequence };
        script.onMessage(script.last);
      },
      close: () => {
        this.#stop(script);
        this.#settle(script, "steer-uncertain");
      },
      steer: (submissionId, text) => {
        const known = script.steers.get(submissionId);
        if (!known) script.steers.set(submissionId, { text, verdict: undefined });
        else if (known.verdict) this.#tell(script, submissionId, known.verdict);
        if (!script.open) this.#settle(script, "steer-returned");
      },
      get pendingSteers() {
        return unread(script).map(([id]) => id);
      },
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
    this.#settle(script, "steer-uncertain");
    script.onMessage({ type: "disconnected" });
  }

  /** Sends the last message again with its old sequence, also after a disconnect. */
  replayLast(runId: string) {
    const { last, onMessage } = this.#find(runId);
    if (!last) throw new Error("The scripted agent has not sent anything yet");
    onMessage(last);
  }

  /** Gives every waiting message the same verdict. */
  #settle(script: LiveScript, verdict: SteerUpdate["type"]) {
    for (const [id, steer] of unread(script)) {
      steer.verdict = verdict;
      this.#tell(script, id, verdict);
    }
  }

  #tell(script: LiveScript, submissionId: string, type: SteerUpdate["type"]) {
    const sequence = ++script.sequence;
    const message: SteerableMessage = type === "steer-read" ? { type, sequence, submissionId, startsRun: false } : { type, sequence, submissionId };
    script.last = message;
    script.onMessage(message);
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
    // Read before the next words, as a real agent does between two steps.
    this.#settle(script, step.type === "text" || step.type === "permission" || step.type === "tool" || step.type === "files" ? "steer-read" : "steer-returned");
    const sequence = ++script.sequence;
    let message: AgentMessage;
    if (step.type === "permission") {
      const requestId = `${script.runId}-permission-${sequence}`;
      script.waitingFor = { requestId, allowed: [...step.allowed], denied: [...step.denied] };
      message = { type: "permission", sequence, requestId, title: step.title, detail: step.detail };
    } else if (step.type === "tool") {
      const read = [script.run.prompt, ...[...script.steers.values()].filter(({ verdict }) => verdict === "steer-read").map(({ text }) => text)];
      this.toolReplies.push(script.run.tool?.call(step.input(read)));
      message = { type: "activity", sequence, activityId: `${script.runId}-tool-${sequence}`, tool: "octave", title: script.run.tool?.name ?? "", status: "completed" };
    } else if (step.type === "files") {
      const folder = script.run.brainstormFolder;
      if (folder) for (const [path, text] of Object.entries(step.files)) {
        mkdirSync(dirname(join(folder, path)), { recursive: true });
        writeFileSync(join(folder, path), text);
      }
      message = { type: "activity", sequence, activityId: `${script.runId}-files-${sequence}`, tool: "Write", title: "Write sample files", status: folder ? "completed" : "failed" };
    } else if (step.type === "text") {
      message = { type: "text", sequence, text: step.text };
    } else if (step.type==="usage") {
      message={type:"usage",sequence,usage:step.usage};
    } else if (step.type === "failed") {
      message = { type: "failed", sequence, code: step.code };
    } else {
      message = { type: "completed", sequence };
    }
    script.last = message;
    script.onMessage(message);
  }
}
