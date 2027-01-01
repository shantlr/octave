import { QuickReplies } from "./quick-replies.ts";
import { randomUUID } from "node:crypto";
import { maxMessageLength, returnToDraft, type UndeliveredAttachment, type AgentSelection, type Entry, type QueueHold, type ResolveSteerResult, type Steer, type SteerChoice, type SteerResult, type SubmittedDraft, type TweakCommit, type WorkspaceChange } from "@octave/contracts";
import type { AgentConnection, AgentMessage, AgentRun } from "./agent.ts";
import type { Record as RecordDiagnostic } from "./diagnostics.ts";
import type { Store, StoredRun, StoredSteer } from "./store.ts";

/**
 * What became of a message that was sent while the agent worked. Until one of these arrives, it is pending.
 * Each message gets one, which is only repeated when the same message is given again.
 */
export type SteerUpdate =
  /**
   * Part of the conversation now. With `startsRun`, the run before it is over: the agent answers this message in a turn of
   * its own, and everything up to the next end belongs to that one, with its own usage.
   */
  | { type: "steer-read"; submissionId: string; startsRun: boolean }
  /** The agent never saw it and gives no answer. It is still the person's text. `undelivered` names the file that kept it back. */
  | { type: "steer-returned"; submissionId: string; undelivered?: UndeliveredAttachment }
  /** Nobody knows whether the agent read it. Only a person may send it again. */
  | { type: "steer-uncertain"; submissionId: string };

export type SteerMessage = SteerUpdate & { sequence: number };

/**
 * What a connection sends when its owner can handle messages during a run. All share one numbering. After a final message,
 * `steer-read` with `startsRun` begins the next run of the same connection, which ends with a final message of its own.
 */
export type SteerableMessage = AgentMessage | SteerMessage;

export interface SteerableConnection extends AgentConnection {
  /**
   * Gives a message to the agent while it works. `submissionId` stays the same for as long as the message exists, and is
   * delivered at most once. The verdict arrives as a `SteerMessage`, which can be before this returns, and also after `close`.
   */
  steer(submissionId: string, text: string): void;
  /** Messages without a verdict. Closing the connection before this is empty can lose the answer to one of them. */
  readonly pendingSteers: readonly string[];
}

export function isSteerMessage<Message extends { type: string }>(message: Message): message is Extract<Message, { type: SteerUpdate["type"] }> {
  return message.type === "steer-read" || message.type === "steer-returned" || message.type === "steer-uncertain";
}

/**
 * One connection to an agent, and the only one of its discussion. It outlives its run while a message has no verdict,
 * and can then go on with another run.
 */
export interface Link {
  replies?: QuickReplies;
  title?: import("./discussion-title.ts").DiscussionTitle;
  /** `leave` when the agent goes on without this Octave, so its files are not final. */
  closeStudio?: (how?: "leave") => void;
  autoPermissions?: boolean;
  permissionChange?: "pending" | "next-run";
  /** Every run that the connection worked on has it. */
  readonly id: string;
  readonly discussionId: string;
  readonly origin: AgentRun["origin"];
  /** The latest run. */
  runId: string;
  /** Parts of its reply so far. A message that was read in between starts the next one. */
  part: number;
  connection: AgentConnection | undefined;
  state: "open" | "closing" | "closed";
  /** The person stopped it. Whatever it may still start has to end at once. */
  readonly isStopped: boolean;
  remoteStopping?: boolean;
  stopTimer: NodeJS.Timeout | undefined;
}

export function createLink(discussionId: string, runId: string, origin: AgentRun["origin"], autoPermissions?: boolean, id: string = randomUUID()): Link {
  return {
    id, discussionId, origin, ...(autoPermissions !== undefined && { autoPermissions }),
    runId, part: 1, connection: undefined, state: "open", stopTimer: undefined,
    get isStopped() { return !!this.remoteStopping || this.stopTimer !== undefined; },
  };
}

export function splitReply(store: Store, link: Link) {
  if (link.replies) link.replies = new QuickReplies();
  const id = replyIdOf(link);
  if (!store.findEntry(id)) return;
  store.finishEntry(id);
  link.part += 1;
}

export const replyIdOf = ({ runId, part }: Link) => (part === 1 ? `${runId}-reply` : `${runId}-reply-${part}`);

/** With the parts of mockups that messages settled. */
export const designsChanged = (store: Store, commits: readonly { revisionId: string }[]): WorkspaceChange[] =>
  [...new Set(commits.flatMap(({ revisionId }) => store.designs.find(revisionId)?.discussionId ?? []))].map((discussionId) => ({ type: "design.synced", discussionId, designs: store.designs.of(discussionId) }));

export function pendingOf({ connection }: Link) {
  return connection && isSteerable(connection) ? connection.pendingSteers : [];
}

function isSteerable(connection: AgentConnection): connection is SteerableConnection {
  return "steer" in connection;
}

/** A message that takes the place of one that was not read. */
interface Replaced {
  replaces?: StoredSteer | undefined;
}

export interface SteerRequest extends Replaced {
  discussionId: string;
  runId: string;
  submissionId: string;
  text: string;
  draft: SubmittedDraft;
}

interface Host {
  store: Store;
  record: RecordDiagnostic;
  change: (work: () => WorkspaceChange[]) => void;
  /** A read message that nobody answers in the run before it. */
  startRun: (link: Link, steer: StoredSteer, sequence: number) => void;
}

/** Messages to a working agent. Each is saved before it is sent, is sent at most once, and becomes a part of the discussion only when it was read. */
export class Steers {
  readonly #host: Host;

  constructor(host: Host) {
    this.#host = host;
  }

  /** What a repeated submission gets. Undefined for a message that is not known. */
  repeated({ discussionId, submissionId, text }: Pick<SteerRequest, "discussionId" | "submissionId" | "text">) {
    const steer = this.#host.store.findSteer(submissionId);
    if (!steer) return undefined;
    // One that went back to the draft is a new message when it is sent again.
    const isSame = steer.discussionId === discussionId && steer.text === text && steer.resolution !== "edit" && steer.resolution !== "discard";
    return { isSame, runId: steer.readerRunId ?? steer.runId };
  }

  send({ discussionId, runId, submissionId, text, draft, replaces }: SteerRequest, link: Link | undefined, run: StoredRun | undefined): SteerResult {
    const { record, change } = this.#host;
    if (!run || !link || link.runId !== runId || (run.status !== "streaming" && run.status !== "waiting" && run.status !== "stopping")) return { status: "rejected", reason: "run-over" };
    if (run.status === "stopping" || link.isStopped) return { status: "rejected", reason: "run-stopping" };
    const { connection } = link;
    if (!connection || !isSteerable(connection)) return { status: "rejected", reason: "not-supported" };

    change(() => this.#save({ discussionId, runId, submissionId, text, draft, replaces }, "pending"));
    record("steer.sent", { discussionId, agentRunId: runId });
    try {
      connection.steer(submissionId, text);
    } catch {
      // It can have left before the error.
      this.#settle(submissionId, "uncertain");
    }
    return { status: "accepted", duplicate: false };
  }

  /** Keeps a message in Octave until the ones before it are done. It never reaches the agent under this ID, but as a new message that replaces it. */
  queue(request: SteerRequest, selection: AgentSelection) {
    this.#host.change(() => this.#save(request, "queued", selection));
    this.#host.record("steer.queued", { discussionId: request.discussionId, agentRunId: request.runId });
  }

  #save({ discussionId, runId, submissionId, text, draft, replaces }: SteerRequest, status: "pending" | "queued", selection?: AgentSelection): WorkspaceChange[] {
    const { store } = this.#host;
    const { changes, commentIds, commits } = this.takeOver(replaces, draft);
    const steer = { id: submissionId, discussionId, runId, text, status };
    const taken = store.addSteer(steer, replaces?.draft ?? draft.returned ?? draft.text, commentIds, selection);
    for (const commit of commits) store.designs.commit(commit, submissionId);
    if (!replaces) store.clearSubmittedDraft(discussionId, draft.text);
    return [...changes, ...designsChanged(store, commits), { type: "steer.changed", steer }, ...(taken.length > 0 ? [{ type: "comments.removed" as const, commentIds: taken }] : [])];
  }

  /** Belongs into a change. Says for each queued message of a discussion whether it still has to wait for the person. */
  hold(discussionId: string, holdFor: (steer: Steer) => QueueHold | null): WorkspaceChange[] {
    return this.#host.store.queuedSteers(discussionId).flatMap(({ hold: previous, ...steer }): WorkspaceChange[] => {
      const hold = holdFor({ ...steer, ...(previous && { hold: previous }) });
      if (hold === (previous ?? null)) return [];
      this.#host.store.setSteerHold(steer.id, hold);
      return [{ type: "steer.changed", steer: { ...steer, ...(hold && { hold }) } }];
    });
  }

  /** Belongs into the change that saves the new message, so the old one can never be sent twice or get lost in between. */
  takeOver(replaced: StoredSteer | undefined, draft: SubmittedDraft): { changes: WorkspaceChange[]; commentIds: string[]; commits: TweakCommit[] } {
    if (!replaced) return { changes: [], commentIds: draft.commentIds, commits: draft.commit ? [draft.commit] : [] };
    const { store } = this.#host;
    store.resolveSteer(replaced.id, "resent");
    return { changes: [{ type: "steer.removed", steerId: replaced.id }], commentIds: [...store.releaseComments(replaced.id), ...store.designComments.release(replaced.id), ...store.review.releaseComments(replaced.id)].map(({ id }) => id), commits: store.designs.releaseCommits(replaced.id) };
  }

  /** A verdict counts whenever it comes, but only the first one for each message. */
  receive(link: Link, message: SteerMessage) {
    const steer = this.#host.store.findSteer(message.submissionId);
    if (steer?.status !== "pending" || steer.discussionId !== link.discussionId) return;
    if (message.type !== "steer-read") this.#settle(steer.id, message.type === "steer-returned" ? "returned" : "uncertain", message.type === "steer-returned" ? message.undelivered : undefined);
    else if (message.startsRun) this.#host.startRun(link, steer, message.sequence);
    else this.#host.change(() => this.#addToRun(link, steer));
  }

  /** The connection is gone, and with it every chance to hear more. */
  giveUp(discussionId?: string) {
    for (const { id } of this.#host.store.pendingSteers(discussionId)) this.#settle(id, "uncertain");
  }

  resolve(steerId: string, choice: SteerChoice): ResolveSteerResult {
    const { store, change } = this.#host;
    const steer = store.findSteer(steerId);
    // The answer to the first command can have been lost.
    if (steer?.resolution === choice) return { status: "accepted" };
    const problem = this.problemWith(steer);
    if (problem || !steer) return { status: "rejected", reason: problem ?? "unknown-message" };
    const joined = returnToDraft(steer.draft, store.draft(steer.discussionId));
    if (choice === "edit" && joined.length > maxMessageLength) return { status: "rejected", reason: "draft-too-long" };
    change(() => {
      store.resolveSteer(steerId, choice);
      const released = designsChanged(store, store.designs.releaseCommits(steerId));
      if (choice === "discard") return [...released, { type: "steer.removed", steerId }];
      const { discussionId, draft } = steer;
      const comments = store.releaseComments(steerId);
      const designComments = store.designComments.release(steerId);
      const codeComments = store.review.releaseComments(steerId);
      if (draft.trim() !== "") store.saveDraft(discussionId, joined);
      // The card leaves last. Until then, a window lets nobody type over the text that comes back.
      return [
        ...released,
        ...(draft.trim() === "" ? [] : [{ type: "draft.returned" as const, discussionId, text: draft }]),
        ...comments.map((comment) => ({ type: "comment.changed" as const, comment })),
        ...designComments.map((comment) => ({ type: "design-comment.changed" as const, comment })),
        ...codeComments.map((comment) => ({ type: "code-comment.changed" as const, comment })),
        { type: "steer.removed", steerId },
      ];
    });
    return { status: "accepted" };
  }

  /** Why a person cannot decide about this message. */
  problemWith(steer: StoredSteer | undefined) {
    if (!steer) return "unknown-message";
    if (steer.status === "pending") return "still-pending";
    return steer.status === "read" || steer.resolution !== null ? "already-resolved" : undefined;
  }

  #settle(steerId: string, status: "returned" | "uncertain", undelivered?: UndeliveredAttachment) {
    this.#host.change(() => {
      this.#host.store.setSteerStatus(steerId, status, undelivered);
      const { id, discussionId, runId, text } = this.#host.store.findSteer(steerId)!;
      return [{ type: "steer.changed", steer: { id, discussionId, runId, text, status, ...(undelivered && { undelivered }) } }];
    });
  }

  /** The reply so far ends here, so that the discussion reads in the order in which it happened. */
  #addToRun(link: Link, { id, discussionId, text }: StoredSteer): WorkspaceChange[] {
    const { store } = this.#host;
    splitReply(store, link);
    const entry: Entry = { id: `${id}-message`, discussionId, runId: link.runId, role: "user", text };
    store.addEntry(entry);
    store.setSteerRead(id, link.runId);
    return [{ type: "steer.removed", steerId: id }, { type: "entry.added", entry }];
  }
}
