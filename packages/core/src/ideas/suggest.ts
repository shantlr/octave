import type { Entry } from "@octave/contracts";

/** Something a message puts off in so many words. */
export interface Proposal {
  /** A starting point for a note. The passages keep the original wording. */
  text: string;
  /** Equal for the same thought in other words around it. */
  topic: string;
  passages: { entryId: string; quote: string }[];
}

const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
/** Nobody writes a sentence this long. It is data or a log. */
const maxSentence = 600;

const later = String.raw`(?:later on|later(?! (?:than|today|versions?|use|in (?:the|this)\b))|at some point|some ?day|one day|eventually|in (?:the|a) future(?: (?:version|iteration|release))?|down the (?:road|line)|another time|some other time)`;
const maybe = String.raw`(?:maybe|perhaps|probably)`;
const thing = String.raw`(?:this|that|it|these|those)`;
const wish = String.raw`(?:(?:we|i|octave|someone)(?:'d (?:like|love) to| (?:would|might) (?:like|love) to| want to| could| might| should| can| may)(?! have\b| not\b)|you (?:could|might)(?! have\b| not\b)|(?:it )?(?:would|could|might) be (?:nice|good|great|useful|helpful|handy|cool|interesting|worth)|let's)`;

const pattern = (...parts: string[]) => new RegExp(String.raw`\b(?:${parts.join("|")})`, "i");
/** These say by themselves that something is put off. */
const explicit = pattern(
  String.raw`${maybe} ${later}\b`,
  String.raw`(?:save|park|leave|keep|put|set|shelve|idea|something|one|that's|that is|this is|it's)\b[^.!?;:]{0,80}?\bfor (?:later|another (?:time|day)|a (?:later|future) (?:version|release|iteration))(?=\s*(?:[.,;:!?)–—-]|$))`,
  String.raw`(?:leave|park|shelve|drop) ${thing}(?: \w+)? for now\b`,
  String.raw`park (?:${thing}|the)\b`,
  String.raw`parked (?:for (?:now|later)|until)\b`,
  String.raw`(?:defer|postpone|shelve|revisit) ${thing}\b`,
  String.raw`come back to ${thing}\b`,
  String.raw`(?:put|add|move|keep)\b[^.!?;:]{0,80}? (?:to|in|on) the backlog\b`,
  String.raw`nice[- ]to[- ]have\b`,
  String.raw`out of scope for now\b`,
);
/** A whole answer, or a label in front of the thought. */
const answer = new RegExp(String.raw`^(?:(?:${maybe} )?not (?:right )?now\b|(?:${maybe} )?${later}\s*[:.!]?$|(?:for later|later|parked|idea for later)\s*:)`, "i");
/** "Later" alone is mostly about time. Together with a wish it puts something off. */
const loose = pattern(String.raw`${later}\b`);
const wished = pattern(wish, String.raw`${maybe}\b`);
/** "Do not park this" wants it now. Verbs such as "add" count only together with "for later" or "the backlog". */
const refused = new RegExp(String.raw`\b(?:don't|do not|never|not|no need to|shouldn't|should not|can't|cannot|won't|will not|didn't|without|instead of|rather than)\s+(?:\w+\s+){0,2}?(?:defer|park|postpone|revisit|shelve|come back|nice|for later|be nice|out of scope|(?:leave|save|keep|put|add|move)\b[^.!?,;:]{0,80}?\b(?:for (?:later|another|a later|a future)|(?:to|in|on) the backlog))`, "i");
/** Said outright, so a "not now" in front of it changes nothing. */
const outright = pattern(String.raw`${maybe} ${later}\b`);

/** Words that are only mentioned, such as a label. */
const mentioned = /"[^"]{1,80}"|“[^”]{1,80}”|`[^`]{1,80}`/g;

function putsOff(sentence: string) {
  const said = straighten(sentence).replace(mentioned, " ").trim();
  return outright.test(said) || (!refused.test(said) && (explicit.test(said) || answer.test(said) || (loose.test(said) && wished.test(said))));
}

const phrases = new RegExp(String.raw`\b(?:for (?:later|now|another (?:time|day)|a (?:later|future) (?:version|release|iteration))|${later}|(?:not )?(?:right )?now|(?:to|in|on) the backlog|nice[- ]to[- ]have|out of scope|parked|park|defer|postpone|shelve|revisit|come back to|${wish}|${maybe})\b`, "gi");
/** These verbs carry meaning, as in "save drafts", unless they are part of putting something off. */
const putAway = /\b(?:leave|save|keep|put|move)\b([^.!?;:]{0,80}?)\b(?:for (?:later|now|another (?:time|day)|a (?:later|future) (?:version|release|iteration))|(?:to|in|on) the backlog)\b/gi;
const fillers = new Set("a an the this that these those them they it its is are be been was i we you us me my our your octave to of and but or so also too just then there here ok okay yes yeah sure no not do does did will would could should might may can let lets s d ll ve re like want add time idea thought one thing things good sounds something shouldn won don doesn didn isn can couldn wouldn aren cannot t".split(" "));

/** The words that carry the thought. Empty when a sentence only refers to another one. */
export function topicOf(text: string) {
  const words = straighten(text).toLowerCase().replace(putAway, " $1 ").replace(phrases, " ").match(/[\p{L}\p{N}]+[+#]*/gu) ?? [];
  return words.filter((word) => !fillers.has(word)).join(" ");
}

const straighten = (text: string) => text.replaceAll("’", "'");

interface Sentence {
  text: string;
  line: number;
}

/** Sentences as they are shown. Code, quotes, tables and headings are not something the writer puts off. */
export function readSentences({ role, text }: Pick<Entry, "role" | "text">): Sentence[] {
  const sentences: Sentence[] = [];
  let fence = "";
  for (const [line, raw] of text.split("\n").entries()) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(raw)?.[1];
    if (fence) {
      if (mark?.startsWith(fence)) fence = "";
      continue;
    }
    if (mark) fence = mark;
    if (mark || /^\s*(?:[>|]|#{1,6}\s)/.test(raw)) continue;
    // A message of the user is shown as it was typed. Only replies are Markdown.
    const shown = role === "agent" ? withoutMarks(raw) : raw;
    for (const { segment } of segmenter.segment(shown)) {
      const sentence = segment.trim();
      if (sentence !== "" && sentence.length <= maxSentence) sentences.push({ text: sentence, line });
    }
  }
  return sentences;
}

/** The lengths are limited, because a long line of unmatched marks would take a time that grows with its square. */
const withoutMarks = (line: string) =>
  line
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "")
    .replace(/!?\[([^\]]{0,300})\]\([^)\s]{0,2000}\)/g, "$1")
    .replace(/(\*\*|__|~~|`)(.{1,300}?)\1/g, "$2")
    .replace(/(?<![\w*])([*_])(?=\S)(.{1,300}?)(?<=\S)\1(?![\w*])/g, "$2");

const upperFirst = (text: string) => text.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());

/** Takes the phrase off the start or the end. Whatever stays unclear keeps its wording. */
function clean(sentence: string) {
  const start = new RegExp(String.raw`^(?:(?:and|but|also|so|oh|btw|by the way)[, ]+)*(?:(?:(?:${maybe} )?${later}|not (?:right )?now|for later|idea for later|parked|park ${thing}(?: for (?:now|later))?)\s*[:,–—-]?\s*(?:but\s+)?)+`, "i");
  const end = new RegExp(String.raw`[,;–—-]?\s*(?:(?:and|but) )?(?:${maybe} )?(?:${later}|for later)\s*[.!]?$`, "i");
  const opening = new RegExp(String.raw`^(?:${maybe} )?(?:let's (?:save|park|leave|keep|put) |(?:we|i|you)(?:'d (?:like|love) to| (?:would|might) (?:like|love) to| want to| could| might| should| can| may) |it (?:would|could|might) be (?:nice|good|great|useful|helpful|handy|cool|interesting) to |let's |${maybe} )(?:(?:also|maybe|perhaps) )*`, "i");
  const straight = straighten(sentence);
  const short = straight.replace(start, "").replace(end, "").replace(opening, "").trim();
  if (short === straight || topicOf(short) === "") return sentence;
  const refusal = /^(?:(?:we|i|you) (?:should not|shouldn't|will not|won't|cannot|can't|do not|don't)|not) (.+?) (?:right )?now[.!]?$/i.exec(short);
  if (refusal) return upperFirst(refusal[1]!);
  const isWhole = short.split(/\s+/).length > 1;
  return isWhole ? upperFirst(short) : sentence;
}

/** `previous` is the message before this one. An answer such as "Maybe later" is about its question. */
export function propose(entry: Entry, previous?: Entry): Proposal[] {
  const sentences = readSentences(entry);
  const found = sentences.flatMap(({ text, line }, index): Proposal[] => {
    if (!putsOff(text)) return [];
    const topic = topicOf(text);
    if (topic !== "") return [{ text: clean(text), topic, passages: [{ entryId: entry.id, quote: text }] }];

    const before = sentences[index - 1];
    const subject = before && topicOf(before.text);
    if (subject) return [{ text: clean(before.text), topic: subject, passages: [{ entryId: entry.id, quote: `${before.text}${before.line === line ? " " : "\n"}${text}` }] }];
    if (index > 0 || entry.role !== "user" || previous?.role !== "agent") return [];

    const asked = readSentences(previous).slice(-3);
    const question = asked.findLast((sentence) => sentence.text.endsWith("?"));
    const questionTopic = question && topicOf(question.text);
    if (!questionTopic) return [];
    return [{ text: question.text, topic: questionTopic, passages: [{ entryId: previous.id, quote: question.text }, { entryId: entry.id, quote: text }] }];
  });
  return [...new Map(found.map((proposal) => [proposal.topic, proposal])).values()];
}
