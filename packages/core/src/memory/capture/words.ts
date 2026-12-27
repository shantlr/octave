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
