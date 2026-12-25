import type { AgentSelection, RunFailure, RunUsage } from "@octave/contracts";

export const backendIds = ["claude-code", "codex"] as const;
export type BackendId = (typeof backendIds)[number];

export type Selection = Omit<AgentSelection, "backendId">;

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
  /** The agent never saw it and gives no answer. It is still the person's text. */
  | { type: "steer-returned"; submissionId: string }
  /** Nobody knows whether the agent read it. Only a person may send it again. */
  | { type: "steer-uncertain"; submissionId: string };

export type SessionEvent =
  | SteerUpdate
  | { type: "text"; text: string }
  | { type: "permission"; key: string; title: string; detail: string }
  /** Nobody can answer this request any more. */
  | { type: "permission-expired"; key: string }
  /** What a later run can continue, and what it really uses. Sent again when the backend changes it. */
  | { type: "session"; providerSessionId: string; selection: Selection }
  /** Sent again with the same ID when it changes. `tool` is the backend's own name for it. */
  | { type: "activity"; activityId: string; tool: string; title: string; status: "running" | "completed" | "failed" }
  /** Something only this backend has, such as a plan or a subagent, as it sent it. */
  | { type: "native"; name: string; payload: unknown }
  | { type: "usage"; usage: RunUsage }
  /** The end of one turn. A session has more than one only when a message during a turn started the next. */
  | { type: "ended"; end: SessionEnd };

export type SessionEnd = { type: "completed" } | { type: "cancelled" } | { type: "failed"; reason: RunFailure } | { type: "disconnected" };

/** Carries a code only. The backend's own text can quote private content. */
export class SessionError extends Error {
  override name = "SessionError";
  readonly reason: RunFailure;

  constructor(reason: RunFailure, cause?: unknown) {
    super(reason, { cause });
    this.reason = reason;
  }
}
