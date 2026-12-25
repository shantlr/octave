/** One submission has one run, so a repeated submission cannot name a second one. */
export function runIdFor(submissionId: string) {
  return `run-${submissionId}`;
}
