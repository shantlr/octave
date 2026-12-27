import { compareCodeComments, renderMessage, type WorkspaceSnapshot } from "@octave/contracts";

/** The comments in a draft, in the order of the text. Those on messages that are not loaded are older than the rest. */
export function commentsOf({ comments, entries }: Pick<WorkspaceSnapshot, "comments" | "entries">, discussionId: string) {
  const own = comments.filter((comment) => comment.discussionId === discussionId);
  if (own.length < 2) return own;
  // Those on the brief come last, because it is what the discussion led to.
  const positions = new Map(entries.map((entry, index) => [entry.id, index]));
  const place = ({ entryId }: (typeof own)[number]) => (entryId === null ? entries.length : (positions.get(entryId) ?? -1));
  return own.sort((one, other) => place(one) - place(other) || one.start - other.start);
}

/** The whole message that would be sent now, with its comments. */
export function messageOf(workspace: Pick<WorkspaceSnapshot, "comments" | "codeComments" | "designComments" | "entries" | "drafts">, discussionId: string) {
  return renderMessage(workspace.drafts[discussionId] ?? "", commentsOf(workspace, discussionId), workspace.codeComments.filter((comment) => comment.discussionId === discussionId).sort(compareCodeComments), workspace.designComments.filter((comment) => comment.discussionId === discussionId));
}
