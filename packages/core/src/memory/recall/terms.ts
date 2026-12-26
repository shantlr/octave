/** Words that say nothing about a topic. Only the most common ones, because a rare word that slips through does no harm. */
const common = new Set(
  "about after all also and any are because been before but can could did does doing done don for from get had has have here how if into it its just let like make maybe more most need new not now off one only or our out over please should some still such than that the their them then there these they this those too use very want was way well were what when where which while who why will with would yes you your".split(" "),
);

const maxTerms = 24;
const maxTitleTerms = 6;
const maxTermLength = 40;

/** Drop, drops, dropped and dropping are the same word. Rough on purpose, because it is only ever compared with itself. */
function stem(word: string) {
  if (word.length < 4) return word;
  const short = word.replace(/(?:ing|ed|(?<!s)s)$/, "");
  if (short.length < 3) return word;
  return (short === word ? word : short.replace(/([^aeiou])\1$/, "$1")).replace(/e$/, "");
}

const wordsOf = (text: string) => text.toLowerCase().normalize("NFKC").split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 1 && word.length <= maxTermLength && !common.has(word));

/** What a text is about, for a comparison with other texts. */
export function termsOf(text: string): ReadonlySet<string> {
  return new Set(wordsOf(text).map(stem));
}

/** Everything that a message is about. The title helps a message such as “make it smaller”. */
export const topicOf = (message: string, title: string) => `${message}\n${title}`;

/** Plain words of the message, then of the title. A long message gives its last ones, because quotes stand before what the person typed. */
export function buildQuery(message: string, title: string) {
  const words = [...new Set(wordsOf(message))];
  const more = wordsOf(title).filter((word, index, all) => !words.includes(word) && all.indexOf(word) === index).slice(0, maxTitleTerms);
  return [...words.slice(-(maxTerms - more.length)), ...more].join(" ");
}
