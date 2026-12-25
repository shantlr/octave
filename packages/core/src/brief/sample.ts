/** What the sample agent answers to a request for a brief. Fixed rules on the records it was given, so the same discussion always gives the same draft. No model is involved. */
export function sampleDraft(prompt: string) {
  const records = prompt.split("\n").flatMap((line) => {
    try {
      const record = JSON.parse(line) as { id?: unknown; from?: unknown; text?: unknown };
      return typeof record.id === "string" && typeof record.text === "string" ? [{ id: record.id, isAgent: record.from === "agent", text: record.text }] : [];
    } catch {
      return [];
    }
  });
  const sentences = records.filter(({ id }) => !id.startsWith("d")).flatMap(({ id, isAgent, text }) => (text.match(/[^.!?\n]+[.!?]?/g) ?? []).map((part) => ({ text: part.trim(), isAgent, sources: [id] })).filter((part) => part.text.length > 3));
  const isParked = (text: string) => /\b(later|some day|at some point|not now)\b/i.test(text);
  const isRuledOut = (text: string) => /\b(instead of|no longer|dropped?|ruled out|rather not)\b/i.test(text);
  const isCheck = (text: string) => /\b(must|has to|have to)\b/i.test(text);
  const isOpen = ({ text, isAgent }: { text: string; isAgent: boolean }) => text.endsWith("?") || (isAgent && /\b(could|I'd|suggest)\b/i.test(text));
  const pick = (test: (sentence: (typeof sentences)[number]) => boolean) => sentences.filter(test).map(({ text, sources }) => ({ text, sources }));
  const goal = sentences.find((sentence) => !sentence.isAgent && !isOpen(sentence) && !isParked(sentence.text) && !isRuledOut(sentence.text) && !isCheck(sentence.text));
  return JSON.stringify({
    goal: goal ? { text: goal.text, sources: goal.sources } : null,
    openQuestions: pick((sentence) => isOpen(sentence) && !isParked(sentence.text)),
    acceptanceChecks: pick((sentence) => !sentence.isAgent && !isOpen(sentence) && isCheck(sentence.text)),
    ruledOut: pick(({ text }) => isRuledOut(text)),
    parked: pick(({ text }) => isParked(text) && !isRuledOut(text)),
  });
}
