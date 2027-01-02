import { appendFileSync, renameSync, statSync } from "node:fs";

/** Only identifiers, numbers and fixed codes. There is no field for text, so private content has no way in. */
export interface DiagnosticDetails {
  discussionId?: string;
  agentRunId?: string;
  implementationId?: string;
  sequence?: number;
  reason?: string;
  durationMs?: number;
  /** From the submission to the first text. */
  firstTextMs?: number;
  eventCount?: number;
  duplicateCount?: number;
  blockedPermissions?: number;
  instructionProfile?: string;
  /** Reply text as UTF-8, before SQLite adds its own overhead. */
  bytesWritten?: number;
  backendId?: string;
  /** From the start of the adapter until it could take a message. */
  startMs?: number;
  /** What an account check was for: a run, the catalog or the quota. */
  during?: string;
  /** Which start of an agent for the same run. */
  attempt?: number;
  /** The steps of an account check, one after the other: until the adapter could be asked, until it answered, and until the account status. */
  adapterMs?: number;
  requestMs?: number;
  statusMs?: number;
  /** Whether the provider could be reached when the check failed, and how long that look took. */
  reach?: "reached" | "unreachable";
  reachMs?: number;
}

export type DiagnosticName =
  | "app.started"
  | "app.stopping"
  | "app.quit-answered"
  | "app.second-launch"
  | "startup.stage"
  | "startup.usable"
  | "startup.failed"
  | "startup.background-failed"
  | "recovery.failed"
  | "recent-sessions.failed"
  | "attachments.cleanup-failed"
  | "recovery.unattached"
  | "recovery.settled"
  | "core.ready"
  | "core.failed"
  | "core.closed"
  | "core.stopped"
  | "window.opened"
  | "window.ready"
  | "window.failed"
  | "window.closed"
  | "window.crashed"
  | "window.load-failed"
  | "command.rejected"
  | "terminal.start"
  | "terminal.stop"
  | "terminal.end"
  | "open-in"
  | "update.started"
  | "update.restarted"
  | "update.failed"
  | "handoff.refused"
  | "handoff.renewed"
  | "discussion.archive-failed"
  | "images.capture-failed"
  | "studio.scan-failed"
  | "studio.picture-failed"
  | "brief.convert-failed"
  | "brief.file-failed"
  | "brief.file-unreadable"
  | "memory.stale"
  | "brief.folder-exported"
  | "run.started"
  | "run.completed"
  | "run.cancelled"
  | "run.failed"
  | "run.interrupted"
  | "request.answered"
  | "request.answer-rejected"
  | "agent.session"
  | "agent.inventory"
  | "agent.text"
  | "agent.activity"
  | "agent.usage"
  | "agent.native"
  | "agent.permission"
  | "agent.request-expired"
  | "agent.blocked"
  | "agent.connection"
  | "agent.completed"
  | "agent.paused"
  | "agent.cancelled"
  | "agent.failed"
  | "agent.event-ignored"
  | "agent.steer-read"
  | "agent.steer-returned"
  | "agent.steer-uncertain"
  | "steer.sent"
  | "steer.queued"
  | "steer.held"
  | "rates.refreshed"
  | "rates.refresh-failed"
  | "brief.started"
  | "brief.completed"
  | "brief.cancelled"
  | "brief.failed"
  | "brief.approved"
  | "memory.reported"
  | "memory.report-failed"
  | "memory.checked"
  | "memory.job-started"
  | "memory.job-skipped"
  | "memory.job-ended"
  | "memory.settings-saved"
  | "lifecycle.observed"
  | "lifecycle.look-failed"
  | "adapter.finished"
  | "runner.start"
  | "runner.paused"
  | "runner.offline"
  | "runner.online"
  | "runner.lost"
  | "runner.continued"
  | "adapter.checked"
  | "account.check-failed"
  | "implementation.launched"
  | "implementation.changed"
  | "implementation.save-failed"
  | "implementation.setup-ended"
  | "implementation.tools-missing"
  | "implementation.processes-left"
  | "completion.started"
  | "completion.settled"
  | "feature.opened"
  | "feature.merging"
  | "feature.settled"
  | "completion.cleaned"
  | "completion.restored"
  | "squash-message.saved"
  | "squash-message.failed"
  | "cleanup.failed"
  | "branch.deleted"
  | "branch.delete-failed"
  | "dropped.deleted"
  | "dropped.delete-failed"
  | "remote.deleted"
  | "remote.delete-failed"
  | "workspace.opened"
  | "workspace.released"
  | "turn.capture-failed"
  | "turn.failed"
  | "workspace.refused"
  | "worktree.step"
  | "worktree.done"
  | "worktree.refused"
  | "worktree.failed";

export type Record = (name: DiagnosticName, details?: DiagnosticDetails) => void;

export interface DiagnosticEvent extends DiagnosticDetails {
  at: string;
  profileId: string;
  launchId: string;
  name: DiagnosticName;
}

const maxFileSize = 256 * 1024;

/** Keeps the current file and one older file per process. Never throws, because a start or a run must not depend on its diagnostics. */
export function createDiagnostics(file: string, { profileId, launchId }: { profileId: string; launchId: string }, maxSize = maxFileSize): Record {
  /** Undefined until the file could be looked at. */
  let size: number | undefined;

  return (name, details = {}) => {
    // Fields are picked one by one, because a caller's object can carry more than its type says, such as a path.
    const { discussionId, agentRunId, implementationId, sequence, reason, durationMs, firstTextMs, eventCount, duplicateCount, blockedPermissions, instructionProfile, bytesWritten, backendId, startMs, during, attempt, adapterMs, requestMs, statusMs, reach, reachMs } = details;
    const event = { at: new Date().toISOString(), profileId, launchId, name, discussionId, agentRunId, implementationId, sequence, reason, durationMs, firstTextMs, eventCount, duplicateCount, blockedPermissions, instructionProfile, bytesWritten, backendId, startMs, during, attempt, adapterMs, requestMs, statusMs, reach, reachMs };
    const line = `${JSON.stringify(event)}\n`;
    try {
      size ??= statSync(file, { throwIfNoEntry: false })?.size ?? 0;
      if (size + line.length > maxSize) {
        renameSync(file, `${file}.1`);
        size = 0;
      }
      appendFileSync(file, line, { mode: 0o600 });
      size += line.length;
    } catch {
      // Losing a diagnostic must not stop the app.
    }
  };
}
