import { compareCodeComments, renderMessage, renderPage, type WorkspaceSnapshot } from "@octave/contracts";

/** The comments in a draft, in the order of the text. Those on messages that are not loaded are older than the rest. */
export function commentsOf({ comments, entries }: Pick<WorkspaceSnapshot, "comments" | "entries">, discussionId: string) {
  const own = comments.filter((comment) => comment.discussionId === discussionId);
  if (own.length < 2) return own;
  // Those on the brief come last, because it is what the discussion led to.
  const positions = new Map(entries.map((entry, index) => [entry.id, index]));
  const place = ({ entryId }: (typeof own)[number]) => (entryId === null ? entries.length : (positions.get(entryId) ?? -1));
  return own.sort((one, other) => place(one) - place(other) || one.start - other.start);
}

/** The message that would be sent now, with its comments. What is selected in the Studio comes on top. */
export function messageOf(workspace: Pick<WorkspaceSnapshot, "comments" | "codeComments" | "designComments" | "entries" | "drafts">, discussionId: string) {
  return renderMessage(workspace.drafts[discussionId] ?? "", commentsOf(workspace, discussionId), workspace.codeComments.filter((comment) => comment.discussionId === discussionId).sort(compareCodeComments), workspace.designComments.filter((comment) => comment.discussionId === discussionId));
}

/**
 * Whether the agent that gets the next message has this page from an earlier one. Another agent in between means a new session, and that starts without it.
 * A run that failed may never have read its message, so the page goes again.
 */
export function hasPage({ runs, entries }: Pick<WorkspaceSnapshot, "runs" | "entries">, discussionId: string, backendId: string, html: string) {
  const own = runs.filter((run) => run.discussionId === discussionId);
  const same = own.slice(own.findLastIndex(({ agent }) => agent.backendId !== backendId) + 1);
  const read = new Set(same.filter(({ status }) => status !== "failed" && status !== "cancelled").map(({ id }) => id));
  const page = renderPage(html);
  return entries.some(({ role, runId, text }) => role === "user" && read.has(runId) && text.includes(page));
}
