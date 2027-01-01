import { createHash, randomUUID } from "node:crypto";
import { defaultDelivery, findSelectionProblem, maxSquashMessageLength, mergeMethodFor, resolveAgent, storableText, type AgentCatalog, type AgentSelection, type MessageProblem, type RunUsage } from "@octave/contracts";
import type { AgentConnection, AgentConnector, AgentMessage, AgentRun, AgentTool } from "../agent.ts";
import type { Record as RecordDiagnostic } from "../diagnostics.ts";
import type { StoredImplementation } from "../implementations/store.ts";
import type { RunRates } from "../pricing/rates.ts";
import type { Link } from "../steering.ts";
import type { Store } from "../store.ts";
import { WorktreeError } from "../worktrees/errors.ts";
import { commitOf, git } from "../worktrees/git.ts";
import { mergeBase } from "./merge-git.ts";
import { describeForMessage, readMessage } from "./message-prompt.ts";

interface Host {
  store: Store;
  record: RecordDiagnostic;
  agent: AgentConnector;
  catalog: () => AgentCatalog;
  /** The current prices of these models. */
  ratesFor: (backendId: string, usage: RunUsage) => RunRates | null;
  /** A request really goes to a provider. */
  onLive: () => void;
  /** Milliseconds an agent has to confirm a stop before its connection is closed. */
  cancelTimeout: number;
}

export interface NamedChanges {
  /** Equal for equal changes, also after they were committed and after the destination got other files. */
  name: string;
  /** The commit that they start from. */
  base: string;
  files: number;
}

interface Wanted {
  implementation: StoredImplementation;
  folder: string;
  target: string;
  tree: string;
  changes: NamedChanges;
  /** The person wants another one than the one that is saved. */
  isRefresh: boolean;
}

type Written = { message: string } | { problem: MessageProblem };

/** The longest that a person waits for a message. */
const timeLimit = 90_000;
const toolName = "draft_squash_message";

/** What `tree` changes since `head` left the destination. Undefined when the two have no commit in common. */
export async function nameChanges(folder: string, target: string, head: string, tree: string): Promise<NamedChanges | undefined> {
  const base = await mergeBase(folder, target, head);
  if (base === undefined) return undefined;
  const { output } = await git(folder, ["diff-tree", "-r", "-z", "--raw", "--no-abbrev", "--no-renames", "--no-ext-diff", base, tree], { isRaw: true });
  // Two parts for each file: what happened to it, and its path.
  return { name: createHash("sha256").update(output).digest("hex"), base, files: Math.floor(output.split("\0").length / 2) };
}

/**
 * The commit message for squashing an implementation. The agent that does the work writes it at the end of a turn, through a tool. It
 * is kept with the name of the changes that it describes, so it is offered for these and for no others.
 */
export class SquashMessages {
  readonly #host: Host;
  /** By implementation. A dialog that was closed and opened again waits for the same request. */
  readonly #writing = new Map<string, { changes: string; answer: Promise<Written> }>();
  readonly #requests = new Set<() => void>();
  #isClosed = false;

  constructor(host: Host) {
    this.#host = host;
  }

  /** For an agent at work. Undefined where nothing is squashed. */
  toolFor(link: Link): AgentTool | undefined {
    const { store } = this.#host;
    const implementation = store.implementations.findByDiscussion(link.discussionId);
    if (!implementation || implementation.completion) return undefined;
    const delivery = store.completions.delivery(implementation.repositoryId) ?? defaultDelivery;
    if (mergeMethodFor(implementation.scope, delivery) !== "squash" || delivery.mode === "manual") return undefined;
    const { id, base } = implementation;
    return {
      name: toolName,
      title: "Prepare the squash message",
      description: describeTool(base),
      inputSchema: { type: "object", properties: { message: { type: "string", description: "The whole commit message: a subject line, and a body after an empty line only when it is needed." } }, required: ["message"], additionalProperties: false },
      onOffered() {},
      call: (input) => {
        const message = clean((input as { message?: unknown } | null | undefined)?.message);
        if (message === undefined) return { text: `Not saved. Send a message with 1 to ${maxSquashMessageLength} characters.`, isError: true };
        if (this.#isClosed || link.state !== "open") return { text: "Not saved. This turn is over.", isError: true };
        try {
          // A connection can go on with another turn.
          store.completions.saveSquashMessage(id, { message, runId: link.runId, changes: null });
        } catch {
          return { text: "Not saved. Go on without it.", isError: true };
        }
        return { text: "Saved for the person to review. Nothing was committed or merged. Do not mention it in your reply.", isError: false };
      },
    };
  }

  /** The turn is over, and `tree` has its files. Only now it is known what the message is about. */
  async captured({ runId, implementationId, checkout, tree }: { runId: string; implementationId: string; checkout: string; tree: string }) {
    const { store, record } = this.#host;
    const saved = store.completions.squashMessage(implementationId);
    if (saved?.runId !== runId || saved.changes !== null) return;
    const { targetRef, baseRef } = store.implementations.find(implementationId)!;
    try {
      const target = await commitOf(checkout, targetRef ?? baseRef);
      const changes = target && (await nameChanges(checkout, target, (await git(checkout, ["rev-parse", "--verify", "HEAD"])).output.trim(), tree));
      if (this.#isClosed || !changes) return;
      store.completions.saveSquashMessage(implementationId, { ...saved, changes: changes.name });
      record("squash-message.saved", { implementationId, agentRunId: runId });
    } catch (error) {
      // Without a name it is never offered, and the dialog asks for a new one.
      if (!(error instanceof WorktreeError)) throw error;
      record("squash-message.failed", { implementationId, agentRunId: runId, reason: error.code });
    }
  }

  /** The saved one when it is about these changes. Otherwise an agent writes one now, apart from the discussion. */
  async get({ isRefresh, ...wanted }: Wanted): Promise<Written> {
    const { id } = wanted.implementation;
    const { name } = wanted.changes;
    const running = this.#writing.get(id);
    if (running?.changes === name) return running.answer;
    const saved = this.#host.store.completions.squashMessage(id);
    if (!isRefresh && saved?.changes === name) return { message: saved.message };
    const answer = this.#write(wanted).finally(() => this.#writing.get(id)?.answer === answer && this.#writing.delete(id));
    this.#writing.set(id, { changes: name, answer });
    return answer;
  }

  close() {
    this.#isClosed = true;
    for (const stop of this.#requests) stop();
  }

  async #write({ implementation: { id, discussionId, scope }, folder, target, tree, changes }: Omit<Wanted, "isRefresh">): Promise<Written> {
    const { store, record, agent, catalog } = this.#host;
    const discussion = store.findDiscussion(discussionId)!;
    const selection = resolveAgent({ catalog: catalog(), defaultAgent: store.defaultAgent() }, store.findProject(discussion.homeProjectId)!, discussion);
    if (!selection) return { problem: "no-agent" };
    if (findSelectionProblem(catalog(), selection)) return { problem: "backend-unavailable" };
    const connect =
      agent.connectIsolated && agent.canIsolate?.(selection.backendId) ? agent.connectIsolated.bind(agent)
      : agent.connectDraft && agent.canResearchDraft?.(selection.backendId) ? agent.connectDraft.bind(agent)
      : undefined;
    if (!connect) return { problem: "drafting-unsupported" };

    const before = store.completions.squashMessage(id);
    const prompt = await describeForMessage({ folder, changes, tree, target, scope: scope.markdown });
    if (this.#isClosed) return { problem: "failed" };
    const started = Date.now();
    const { reply, reason } = await this.#ask(discussionId, selection, prompt, connect);
    const message = reply === undefined ? undefined : clean(readMessage(reply));
    if (this.#isClosed) return { problem: "failed" };
    const details = { implementationId: id, backendId: selection.backendId, durationMs: Date.now() - started };
    if (message === undefined) {
      record("squash-message.failed", { ...details, reason: reason ?? "unreadable-reply" });
      return { problem: "failed" };
    }
    // A turn that ended meanwhile wrote about newer changes.
    const now = store.completions.squashMessage(id);
    if (now?.message === before?.message && now?.runId === before?.runId && now?.changes === before?.changes) store.completions.saveSquashMessage(id, { message, runId: null, changes: changes.name });
    record("squash-message.saved", details);
    return { message };
  }

  /** One request with a session of its own. It gets everything in its prompt, and is never allowed anything. */
  #ask(discussionId: string, selection: AgentSelection, prompt: string, connect: (run: AgentRun, onMessage: (message: AgentMessage) => void) => AgentConnection) {
    const { store, ratesFor, onLive, cancelTimeout } = this.#host;
    const id = `squash-message-${randomUUID()}`;
    return new Promise<{ reply?: string; reason?: string }>((resolve) => {
      let connection: AgentConnection | undefined;
      let reply = "";
      let last = 0;
      let problem: string | undefined;
      let isOver = false;
      let timer: NodeJS.Timeout;
      const end = (reason?: string) => {
        if (isOver) return;
        isOver = true;
        clearTimeout(timer);
        this.#requests.delete(close);
        store.completions.activeRequests.delete(id);
        connection?.close();
        resolve(reason === undefined ? { reply } : { reason });
      };
      const close = () => end("app-stopped");
      /** Its usage comes with its end, so that is worth a moment. */
      const stop = (reason: string) => {
        if (problem !== undefined) return;
        problem = reason;
        clearTimeout(timer);
        timer = setTimeout(() => end(reason), cancelTimeout);
        connection?.cancel();
      };
      timer = setTimeout(() => stop("timeout"), timeLimit);
      this.#requests.add(close);

      const receive = (message: AgentMessage) => {
        if (isOver) return;
        if (message.type === "disconnected") return end(problem ?? "disconnected");
        if (message.sequence <= last) return;
        // Without a part of the reply, the rest can still look complete.
        if (message.sequence !== last + 1) return end("missing-event");
        last = message.sequence;
        switch (message.type) {
          case "text":
            if (message.startsMessage) reply = "";
            reply += message.text;
            if (reply.length > 2 * maxSquashMessageLength) stop("reply-too-long");
            return;
          case "usage":
            return store.completions.setMessageUsage(id, message.usage, connection?.source === "live" ? ratesFor(selection.backendId, message.usage) : null);
          case "permission":
            connection?.answer(message.requestId, "deny");
            return stop("used-tool");
          case "completed":
            return end(problem);
          case "cancelled":
            return end(problem ?? "stopped");
          case "failed":
            return end(problem ?? message.code);
          case "paused":
            return end(problem ?? message.pause.reason);
        }
      };

      try {
        store.completions.addMessageRequest(id, discussionId, selection);
        connection = connect({ runId: id, discussionId, submissionId: id, prompt, origin: "user", selection, session: { id, providerSessionId: null }, handoff: null }, receive);
        const source = connection.source ?? "sample";
        store.completions.setMessageSource(id, source);
        if (source === "live") onLive();
      } catch {
        end("start-failed");
      }
    });
  }
}

/** As Git keeps it, apart from the last line break. Undefined when it is no message. */
function clean(value: unknown) {
  if (typeof value !== "string") return undefined;
  const message = storableText(value).replaceAll("\r\n", "\n").trim();
  return message === "" || message.length > maxSquashMessageLength ? undefined : message;
}

const describeTool = (base: string) => `Save the message for the one commit that this whole implementation becomes when the person merges it.
Call it once, as the last step before your final reply, when you changed files in this turn or have not saved a message in this discussion yet. Skip it when the changes are the same as at your last call, and also when the work is not finished.
Look at the final diff first: everything since ${base.slice(0, 10)} on this branch, with edits that are not committed. Describe that whole change, and not only this turn. The approved scope is context.
Follow the commit conventions that the repository states, for example in AGENTS.md, CLAUDE.md, CONTRIBUTING.md or a commitlint configuration, also where recent commits look different. Only without any, follow recent commits: git log --no-merges.
The person reviews the message, and nothing is committed or merged by this.`;
