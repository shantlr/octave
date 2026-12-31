import { SessionUpdate } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { BackendId } from "./backends.ts";

const transportErrors = ["httpConnectionFailed", "responseStreamConnectionFailed", "responseStreamDisconnected", "responseTooManyFailedAttempts"];

interface CodexError {
  willRetry?: unknown;
  codexErrorInfo?: Record<string, { httpStatusCode?: number | null } | null> | string | null;
}

/** Codex 0.179.0 lost its provider and tries again by itself. An answer of the provider, such as a wrong sign-in, is no lost connection. */
export function retriedConnection(update: SessionUpdate) {
  if (!SessionUpdate.isSessionInfoUpdate(update)) return false;
  const error = (update._meta as { codex?: { error?: CodexError } } | null | undefined)?.codex?.error;
  if (error?.willRetry !== true || typeof error.codexErrorInfo !== "object") return false;
  const [kind, details] = Object.entries(error.codexErrorInfo ?? {})[0] ?? [];
  const status = details?.httpStatusCode ?? null;
  return kind !== undefined && transportErrors.includes(kind) && (status === null || status >= 500);
}

const codexGone = "Connection to Codex was lost.";

/**
 * The program of the agent ended, and its adapter is still there. Both adapters call every tool that ran until then failed, and
 * report an ordinary error. As seen with Claude Code's adapter 0.119.2 and Codex's adapter 2.17.0 on 28 December 2026.
 */
export function isAgentGone(backendId: BackendId, code: unknown, message: unknown) {
  if (backendId === "codex") return code === 1001;
  return code === -32603 && typeof message === "string" && /Claude Code stopped\.|process exited unexpectedly/.test(message);
}

/** The agent itself is fine, but has no such session any more. Every other refusal of a session is one to start. */
export const isSessionGone = (code: unknown, message: unknown) => code === -32002 || (typeof message === "string" && /no (?:archived )?rollout found for thread id|No conversation found with session ID/.test(message));

/** The adapter of Codex adds this to the reply, as if the agent had said it. */
export const saysAgentIsGone = (backendId: BackendId, update: SessionUpdate) =>
  backendId === "codex" && SessionUpdate.isAgentMessageChunk(update) && update.content.type === "text" && update.content.text === codexGone;

/**
 * Claude Code has no code for this. Its last words are, for example, "API Error: Connection dropped (ECONNRESET)", as seen in a
 * real run on 28 December 2026. The text is only looked at here, and goes nowhere.
 */
export function isConnectionProblem(message: unknown) {
  return typeof message === "string" && /API Error:.*(\bconnection|\bconnect\b|network|timed out|ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH)/i.test(message);
}
