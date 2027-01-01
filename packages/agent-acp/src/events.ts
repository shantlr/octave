import type { AccountProblem, BackgroundCheck, AgentSelection, RunFailure, RunOutage, RunUsage, SessionInventory, AgentStartError } from "@octave/contracts";
import type { SteerUpdate, ToolEffect } from "@octave/core";

export { backendIds, type BackendId } from "./backends.ts";

export type Selection = Omit<AgentSelection, "backendId">;

export type { SteerUpdate };

export type SessionEvent =
  | SteerUpdate
  | { type: "text"; text: string; startsMessage?: boolean }
  | { type: "permission"; canAllowSession?: boolean; outsideSandbox?: boolean; key: string; title: string; detail: string; activityId?: string }
  /** Nobody can answer this request any more. */
  | { type: "permission-expired"; key: string }
  /** Octave refused this by itself, and nobody was asked. */
  | { type: "blocked"; activityId?: string; key: string; title: string }
  /** What a later run can continue, and what it really uses. Sent again when the backend changes it. */
  | { type: "session"; providerSessionId: string; selection: Selection }
  /** What the session gives its agent. Sent again when that changes. */
  | { type: "inventory"; inventory: SessionInventory }
  /** Sent again with the same ID when it changes. `tool` is the backend's own name for it. */
  | { type: "activity"; input?: string; atMs?: number; detail?: string; check?: BackgroundCheck; activityId: string; tool: string; title: string; status: "running" | "completed" | "failed"; effect?: ToolEffect }
  /** Something only this backend has, such as a plan or a subagent, as it sent it. */
  | { type: "native"; name: string; payload: unknown }
  /** The agent lost its provider and tries again by itself, or has it back. */
  | { type: "connection"; state: Extract<RunOutage["state"], "lost"> | "connected" }
  | { type: "usage"; usage: RunUsage }
  /** The end of one turn. A session has more than one only when a message during a turn started the next. */
  | { type: "ended"; end: SessionEnd };

/** `isUnsent` when it ended before the first message was sent. */
export type SessionEnd = { type: "completed" } | { type: "cancelled"; isUnsent?: true } | { type: "failed"; reason: RunFailure; accountProblem?: AccountProblem | undefined; startError?: AgentStartError; isUnsent?: true } | { type: "disconnected" };

/** Carries a code only. The backend's own text can quote private content. */
export class SessionError extends Error {
  override name = "SessionError";
  readonly reason: RunFailure;

  /** Set when the account check refused. */
  readonly accountProblem: AccountProblem | undefined;

  constructor(reason: RunFailure, cause?: unknown, accountProblem?: AccountProblem) {
    super(reason, { cause });
    this.reason = reason;
    this.accountProblem = accountProblem;
  }
}
