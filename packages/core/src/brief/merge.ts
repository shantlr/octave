import { briefLines, briefSections, currentEvidence, type Brief } from "@octave/contracts";

/** Merge edits against the copy that the writer actually received. A disputed
 * replacement stays out of the agreed text until someone settles it. */
export function mergeBrief(base: Brief, saved: Brief, proposed: Brief): Brief {
  const next = { ...saved };
  const conflicts: string[] = [];
  const remaining = new Set([...briefLines(saved.openQuestions), ...briefLines(proposed.openQuestions)]);
  const answeredTwice = briefLines(base.openQuestions).filter(question => !remaining.has(question));
  for (const key of briefSections) {
    const lines = (brief: Brief) => key === "goal" ? brief.goal.split("\n") : briefLines(brief[key]);
    const original = lines(base);
    const current = lines(saved);
    const incoming = lines(proposed);
    if (incoming.join("\n") === original.join("\n") || incoming.join("\n") === current.join("\n")) continue;
    if (current.join("\n") === original.join("\n")) {
      next[key] = proposed[key];
      continue;
    }
    const originalSet = new Set(original);
    const incomingSet = new Set(incoming);
    const currentSet = new Set(current);
    const removed = original.filter(line => !incomingSet.has(line));
    const added = incoming.filter(line => !originalSet.has(line));
    if (removed.some(line => !currentSet.has(line)) || (key === "goal" && !base.goal)) {
      conflicts.push(`Conflicting edit to ${key}: ${added.join(" ") || "Remove " + removed.join(" ")} — keep this change?`);
      continue;
    }
    const removedSet = new Set(removed);
    const merged = current.filter(line => !removedSet.has(line));
    for (const line of added) {
      if (merged.includes(line)) continue;
      const after = incoming.slice(incoming.indexOf(line) + 1).find(item => merged.includes(item));
      merged.splice(after === undefined ? merged.length : merged.indexOf(after), 0, line);
    }
    next[key] = merged.join("\n");
  }
  if (answeredTwice.length && briefSections.some(key => key !== "openQuestions" && proposed[key] !== base[key] && proposed[key] !== saved[key])) {
    for (const question of answeredTwice) conflicts.push(`Two threads answered “${question}” — which answer should stand?`);
  }
  next.openQuestions = [next.openQuestions, ...conflicts].filter(Boolean).join("\n");
  next.evidence = currentEvidence(next);
  return next;
}
