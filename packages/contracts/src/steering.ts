import type { SelectionProblem, UndeliveredAttachment } from "./agents.ts";

/**
 * - `pending`: saved, and on its way to the agent. Nobody knows yet whether the agent will read it.
 * - `returned`: the agent never saw it. It is still only the person's text.
 * - `uncertain`: it may or may not have been read. Only a person may send it again.
 * - `queued`: it waits in Octave, and is sent as the next message once those before it are done.
 */
export type SteerStatus = "pending" | "returned" | "uncertain" | "queued";

/**
 * Why a queued message waits for the person instead of being sent by itself.
 * - `stopped`: the person stopped the work before it.
 * - `attention`: the work before it did not finish.
 * - `refused`: it could not be sent as it is.
 */
export type QueueHold = "stopped" | "attention" | "refused";

/**
 * A message that was written while an agent worked, and that is not part of the discussion.
 * As soon as the agent reads it, it becomes an entry of the run that reads it and leaves this list.
 */
export interface Steer {
  /** The submission ID. Stays the same for as long as the message exists. */
  id: string;
  discussionId: string;
  /** The run that worked when it was sent. */
  runId: string;
  /** The whole message, as the agent gets it. */
  text: string;
  status: SteerStatus;
  /** Only for `queued`. Without it, the message is sent by itself. */
  hold?: QueueHold;
  /** Only for `returned`: the file that could not be delivered with it. */
  undelivered?: UndeliveredAttachment;
}

export type SteerResult =
  /** Saved. `duplicate` when this message is known already, so nothing was sent for it again. */
  | { status: "accepted"; duplicate: boolean; /** It waits its turn in Octave. */ isQueued?: true }
  /**
   * Nothing was saved or sent, and the draft is as it was.
   * `run-over`: the reply ended first. `run-stopping`: nothing may follow a stop. `not-supported`: this agent takes no messages while it works. `part-settled`: the part of a mockup that it commits is settled already, or gone.
   */
  | { status: "rejected"; reason: "unknown-discussion" | "run-over" | "run-stopping" | "not-supported" | "submission-conflict" | "part-settled" };

/** `edit` puts it back in front of the draft, together with its comments, unless the draft could then not be saved any more. `discard` drops it. */
export type SteerChoice = "edit" | "discard";

export type ResolveSteerResult = { status: "accepted" } | { status: "rejected"; reason: "unknown-message" | "still-pending" | "already-resolved" | "draft-too-long" };

/** Sent again only by a person: during a run to the agent that works, otherwise as the next message. */
export type ResendSteerResult =
  | { status: "accepted"; duplicate: boolean }
  | { status: "rejected"; reason: Extract<ResolveSteerResult, { status: "rejected" }>["reason"] | Extract<SteerResult, { status: "rejected" }>["reason"] | "discussion-closed" | "discussion-unreadable" | "run-active" | "workspace-unavailable" | "knowledge-changed" | SelectionProblem }
  | { status: "rejected"; reason: "decisions-too-long"; characters: number; limit: number };

export type SteerChange =
  | { type: "steer.changed"; steer: Steer }
  /** Read, sent again, back in the draft or discarded. */
  | { type: "steer.removed"; steerId: string }
  /** Goes in front of whatever is in the draft by now. Its comments come as `comment.changed`. */
  | { type: "draft.returned"; discussionId: string; text: string };

/** What comes back never replaces something newer. */
export function returnToDraft(returned: string, draft: string) {
  return [returned, draft].filter((text) => text.trim() !== "").join("\n\n");
}

