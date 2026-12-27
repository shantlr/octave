import type { SteerResult, SubmitResult } from "@octave/contracts";

/** A draft can be retried after switching discussions, or when the working agent has finished. */
const open = new Map<string, { id: string; text: string }>();

export async function sendDraft<Result extends SubmitResult | SteerResult>(discussionId: string, text: string, send: (id: string) => Promise<Result>): Promise<Result> {
  const known = open.get(discussionId);
  const id = known?.text === text ? known.id : `submission-${crypto.randomUUID()}`;
  open.set(discussionId, { id, text });

  // A lost answer or a temporary refusal leaves the same ID for the next attempt.
  const result = await send(id);
  if (result.status === "accepted" || result.reason === "submission-conflict") forgetSubmission(discussionId, id);
  return result;
}

/** An answer to an older message must not clear a newer draft's retry ID. */
export function forgetSubmission(discussionId: string, id: string) {
  if (open.get(discussionId)?.id === id) open.delete(discussionId);
}
