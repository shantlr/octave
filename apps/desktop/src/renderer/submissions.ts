/** Messages without an answer from the core, by discussion. They live here because a composer goes away when another discussion opens. */
const open = new Map<string, { id: string; text: string }>();

/** The same text keeps its ID until the core has answered, so a lost answer cannot turn into a second message. */
export function submissionFor(discussionId: string, text: string) {
  const known = open.get(discussionId);
  if (known?.text === text) return known.id;
  const id = `submission-${crypto.randomUUID()}`;
  open.set(discussionId, { id, text });
  return id;
}

/** From here on, the same text is a new message. */
export function forgetSubmission(discussionId: string) {
  open.delete(discussionId);
}
