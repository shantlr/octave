const segmenter = new Intl.Segmenter("en", { granularity: "word" });

/** Say nothing alone. A "not", a number or an "only" is no such word, because it changes what a sentence means. */
const fillers = new Set("a an the this that these those it its i me my we us our you your they them their is are was were be been being am do does did done has have had will use uses used using of to in on at by for from with as and so than then there here".split(" "));
const negations = new Set(["no", "not", "none", "never", "nothing"]);

export const wordsOf = (text: string) => [...segmenter.segment(text.normalize("NFKC").toLowerCase())].filter(({ isWordLike }) => isWordLike).map(({ segment }) => segment);

export const plain = (text: string) => wordsOf(text).join(" ");

/** The same word, or two forms of it. */
const isAkin = (one: string, other: string) => one === other || (one.length >= 5 && other.length >= 5 && one.slice(0, 5) === other.slice(0, 5));

const longWords = (text: string) => wordsOf(text).filter((word) => word.length > 3);

export function sharesWords(one: string, other: string) {
  const words = longWords(other);
  return longWords(one).some((word) => words.some((candidate) => isAkin(word, candidate)));
}

const contentWords = (text: string) => wordsOf(text.replaceAll("’", "'")).filter((word) => !fillers.has(word));

/** Whether a short answer names something of the statement by itself. A "no" or a "2" can be about anything. */
export function namesPartOf(answer: string, statement: string) {
  const words = contentWords(statement);
  return contentWords(answer).some((word) => !negations.has(word) && !/^\d+$/.test(word) && words.some((candidate) => isAkin(word, candidate)));
}

/** Everything that the statement says is also in the source, down to a "not" or a number. */
export function addsNothing(statement: string, source: string) {
  const words = contentWords(source);
  return contentWords(statement).every((word) => words.some((candidate) => isAkin(word, candidate)));
}

/**
 * What a description in other words is about. It has to share at least two longer words and half of its own, and more than with
 * anything else. Undefined when that leaves a choice, because a guess would put the wrong thing out of force.
 */
export function clearMatch<Item extends { text: string }>(description: string, items: readonly Item[]): Item | undefined {
  const words = [...new Set(longWords(description))];
  const scored = items
    .map((item) => {
      const others = longWords(item.text);
      return { item, score: words.filter((word) => others.some((other) => isAkin(word, other))).length };
    })
    .sort((one, other) => other.score - one.score);
  const [best, next] = scored;
  return best && best.score >= 2 && best.score * 2 >= words.length && best.score > (next?.score ?? 0) ? best.item : undefined;
}

/** Whether two rules say the same in other words. Each has to share most of what the other one says, because two rules about tests are still two. */
export function saysTheSame(one: string, other: string) {
  const [words, others] = [one, other].map((text) => [...new Set(contentWords(text))]);
  const isCovered = (these: string[], those: string[]) => these.filter((word) => those.some((candidate) => isAkin(word, candidate))).length >= Math.max(2, these.length * 0.6);
  const denies = (these: string[]) => these.some((word) => negations.has(word) || /n't$/.test(word));
  return denies(words!) === denies(others!) && isCovered(words!, others!) && isCovered(others!, words!);
}

/** As a whole word, whatever is around it. */
export function mentions(text: string, name: string) {
  const words = plain(name);
  return words !== "" && ` ${plain(text)} `.includes(` ${words} `);
}

const place = /(?:^|[\s"'`(])(?:~|\.{1,2})?\/[\w.-]+|[a-z]:\\|\b[a-z][a-z0-9+.-]*:\/\/|\bwww\.|\S@\S+\.\S|\b[\w-]+\.(?:[cm]?[jt]sx?|css|html?|json|md|py|swift|sql|ya?ml|toml)\b/i;

/** Names a project or a place, so it says something about the work in it. */
export const isAboutWork = (text: string, names: readonly string[]) => place.test(text) || names.some((name) => mentions(text, name));

const sentences = new Intl.Segmenter("en", { granularity: "sentence" });
const standing = /\b(?:always|never|generally|in general|as a rule|from now on|in (?:the )?future|every project|(?:whole|entire|all of the) project|project[- ]wide|for (?:the|this) project|(?:other|all|later|future) discussions)\b/i;
const passing = /\b(?:for now|this time|this once|just once|(?:for|in|on) this (?:change|fix|branch|commit|task|step|implementation|pull request|pr|one))\b/i;
/** Whether these words are about the step at hand, so no rule can come from them. Only knows English. */
export const isPassing = (text: string) => passing.test(text);
const oneProject = /\b(?:in|for|of) (?:this|the|our) (?:project|repo(?:sitory)?|app)\b/i;
/** Whether they hold for one project, and leave every other one as it is. */
export const isForProject = (text: string) => oneProject.test(text);
const taste = /\bI (?:(?:really|usually|also) )?(?:prefer|like|dislike|hate|don['’]t like)\b/i;

/**
 * Whether the sentences around these words say by themselves that they hold for more than the work at hand. A remark such as
 * "Use euros here" does not, whatever an agent makes of it. Only knows English. Anything else is no.
 */
export function holdsInGeneral(text: string, { start, end }: { start: number; end: number }, isPersonal: boolean) {
  const around = [...sentences.segment(text)].filter(({ index, segment }) => index < end && index + segment.length > start).map(({ segment }) => segment).join("");
  if (passing.test(around)) return false;
  return standing.test(around) || (isPersonal && taste.test(around) && !/\bhere\b/i.test(around));
}

const counted = "first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th";
const ordinal = `${counted}|last|latter|former|other|previous|earlier|original|chosen|selected|approved|suggested|proposed|(?:more |less )?(?:simpler|shorter|longer|smaller|larger|bigger|darker|lighter)`;
/** Only ever part of the talk about a design. */
const sketch = "mock-?ups?|prototypes?|variants?|variations?|proposals?|concepts?";
/** Can also be a part of the product, so these only count as the thing that was chosen. */
const choice = "drafts?|options?|versions?|alternatives?|approach|directions?|designs?|wording|phrasing|ones?";
const choosing = "use|uses|using|choose|chose|chooses|pick|picks|picked|take|prefer|prefers|preferred|like|likes|adopt|follow|implement|build|want|wants|go(?:es)? (?:with|for)|from|per";
const pointers = [
  new RegExp(`\\b(?:the|that|this|your|my) (?:${counted}) (?:[\\w-]+ )?(?:${sketch})\\b`, "i"),
  new RegExp(`\\b(?:${choosing}) (?:the|that|this|your|my) (?:${ordinal}) (?:[\\w-]+ )?(?:${sketch}|${choice})\\b`, "i"),
  new RegExp(`\\b(?:${choosing}) (?:that|this) (?:one|${sketch})\\b`, "i"),
  /\b(?:[Oo]ption|[Vv]ariant|[Vv]ariation|[Mm]ock-?up|[Pp]roposal|[Dd]irection|[Cc]oncept|[Pp]rototype) (?:#?\d+|[A-Z]\d*)\b/,
  /\bversion [A-Z]\d*\b/,
  /[“"'‘][^”"'’\n]{1,60}[”"'’] (?:mock-?up|prototype|variant|variation|proposal|concept|option|version|direction|approach|design)\b/i,
  /\b(?:as (?:discussed|suggested|proposed|agreed)|(?:mock-?up|prototype|variant|proposal|suggestion|option|design|wording) (?:above|below))\b/i,
];
const quotedWording = /[“"'‘]([^”"'’\n]{1,60})[”"'’] (?:wording|phrasing|copy|text)\b/gi;

/**
 * What a statement points at instead of saying it, such as “the first mockup”. Nobody can follow that outside of the discussion.
 * `labels`: the names that replies gave to what they offered, because “the ‘Even simpler’ wording” is one, and “the ‘Save’
 * wording” is the wording itself. Only knows English. Anything else passes.
 */
export function findPointer(statement: string, labels: ReadonlySet<string> = new Set()): string | undefined {
  for (const pointer of pointers) {
    const found = pointer.exec(statement);
    if (found) return found[0];
  }
  return [...statement.matchAll(quotedWording)].find(([, name]) => labels.has(plain(name!)))?.[0];
}

/** The names in a reply that offers something: a heading, or the bold start of a line. */
export function labelsIn(reply: string): string[] {
  return reply.split("\n").flatMap((line) => {
    const name = /^\s*#{1,6}\s+(.+?)\s*#*$/.exec(line)?.[1] ?? /^\s*(?:[-*+]\s+|\d+[.)]\s+)?\*\*(.+?)\*\*/.exec(line)?.[1];
    const words = name === undefined ? "" : plain(name.replace(/^\s*(?:\d+[.)]|option \w+[:.])\s*/i, ""));
    return words === "" ? [] : [words];
  });
}

const bareChoice = new RegExp(`^\\W*(?:(?:the|that|this) )?(?:(?:${ordinal}|\\d+)(?: (?:${sketch}|${choice}))?|(?:option|variant|version|mock-?up) \\w+|(?:that|this) one)\\W*$`, "i");
/** An answer that is nothing but the name of what was offered. */
export const isBareChoice = (answer: string, labels: ReadonlySet<string>) => bareChoice.test(answer) || labels.has(plain(answer));

/** Whether most of what a statement says is also in one of the texts. */
export function restsOn(statement: string, source: string) {
  const words = [...new Set(longWords(statement))];
  const known = longWords(source);
  return words.length > 0 && words.filter((word) => known.some((other) => isAkin(word, other))).length * 2 >= words.length;
}

const over = /\b(?:fixed|solved|resolved|gone|works|working|sorted|no longer|not (?:a|an) (?:problem|issue) any ?more|(?:happen|occur|appear|break|fail|crash|flicker)s? any ?more|stopped|disappeared)\b/i;
const notOver = /\?|\b(?:not|isn['’]t|aren['’]t|never|nothing|hardly|barely) (?:\w+ )?(?:fixed|solved|resolved|gone|works|working|sorted)\b|\b(?:doesn|don|didn|won|can)['’]?t (?:work|stop|disappear)\b|\bstill\b|\b(?:should|must|needs?|(?:has|have|had) to|want|wants|could|can|would|will|if|once|when|until|unless|after|before|get|to) (?:\w+ ){0,4}(?:be |get |is |are |it['’]?s )?(?:fixed|solved|resolved|gone|sorted|working|works)\b|\b(?:brief|plan|proposal|design|mock-?up) (?:is|looks|was)\b/i;
/** Whether the person says that a problem is over. A plan, a wish or an approval is not that. Only knows English. */
export const saysSolved = (text: string) => over.test(text) && !notOver.test(text.replace(/\bnot (?:a|an) (?:problem|issue) any ?more\b/gi, "solved"));
