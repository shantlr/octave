import { briefSections, currentEvidence, documentText, emptyBrief, hasBriefText, maxMessageLength, type Brief, type BriefDraft, type BriefSection, type ProposedItem } from "@octave/contracts";

/** Whether two texts of a section make the same brief. Saving drops what only the typing needs, such as an empty line at the end. */
export function isSameText(section: BriefSection, one: string, other: string) {
  const read = (text: string) => documentText({ ...emptyBrief, [section]: text });
  return one === other || read(one).trim() === read(other).trim();
}

/** What a section offers that is not in the brief already. */
export const newItems = (brief: Brief, section: BriefSection, items: ProposedItem[]) => items.filter(({ text }) => !hasBriefText(brief, section, text));

/** Sections with something new that the user has not decided about. */
export function openSections(brief: Brief, { proposal, choices }: Pick<BriefDraft, "proposal" | "choices">) {
  return briefSections.filter((section) => proposal && choices[section] === undefined && newItems(brief, section, proposal[section]).length > 0);
}

/** Below what is there, which stays as it is. Undefined when it would get too long to save. */
export function addItems(brief: Brief, section: BriefSection, items: ProposedItem[]) {
  const added = newItems(brief, section, items);
  const before = brief[section].trimEnd();
  return write(brief, section, [before, ...added.map(({ text }) => text)].filter(Boolean).join(section === "goal" ? "\n\n" : "\n"), added);
}

/** Only for an explicit choice, because the user's own words go away. */
export function replaceItems(brief: Brief, section: BriefSection, items: ProposedItem[]) {
  return write(brief, section, items.map(({ text }) => text).join("\n"), items);
}

function write(brief: Brief, section: BriefSection, text: string, items: ProposedItem[]): Brief | undefined {
  if (text.length > maxMessageLength) return undefined;
  const written = new Set(items.map((item) => item.text));
  const next = { ...brief, [section]: text };
  // Lines that are gone lose their sources here, so the same words written later by hand do not get them back.
  const others = currentEvidence(next).filter((evidence) => evidence.section !== section || !written.has(evidence.text));
  return { ...next, evidence: [...others, ...items.map(({ text, references }) => ({ section, text, references }))] };
}
