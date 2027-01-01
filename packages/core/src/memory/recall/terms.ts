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

const stemsOf = (words: string) => new Set(words.split(" ").map(stem));

/** Too small to be a topic. */
const small = new Set("am an as at be by do go he if in is it me my no of ok on or so to up us we again back both down each every here him her his hers she off onto same since through until upon via within without under between during being having other another much many few ever never always already yet still quite rather may might must shall every didn doesn isn aren wasn won wouldn couldn shouldn don ve ll re".split(" "));
/** What the person asks for, and how they agree to it. “Review the export” is about the export. */
const requests = stemsOf(
  "review check improve fix add change update implement build create test show open close merge commit remove move rename help look think explain write read start stop finish continue try see find give tell describe suggest compare investigate handle keep put take run ship start work go lets yep yup yeah ok okay sure right great thanks thank nice good cool perfect fine again first next last also really bit little better sense everything something anything nothing",
);
/** These also name a part of the product, such as “the review” or “the review pane”. */
const nameable = stemsOf("review test commit merge build");
/** Too common in the records of any project to say what one of them is about. */
const generic = stemsOf("project app application pane panel page window screen view button row user person people thing stuff part feature item way idea issue problem version question example current existing");
/** After another word, these make a name of the two, such as “project page”. */
const places = stemsOf("pane panel page window screen view button row");
const determiners = new Set("the a an this that these those my our your their its each every in of during".split(" "));

/** Words for the same thing. Only what people really use for one another, because each of them brings in more records. */
const alike = ["sidebar navigation nav rail", "knowledge memory", "mockup prototype", "draft unsent"].map((words) => words.split(" "));
const alikeByStem = new Map(alike.flatMap((words) => words.map((word) => [stem(word), words] as const)));
/** One term for all of them. */
const shared = (term: string) => stem(alikeByStem.get(term)?.[0] ?? term);
/** The terms of a record, for a comparison with a subject. */
export const recordTermsOf = (text: string): ReadonlySet<string> => new Set([...termsOf(text)].map(shared));

/** What a message is about, as far as its words say. */
export interface Subject {
  /** One of these is enough to connect a record with the message. */
  own: ReadonlySet<string>;
  /** Names of two common words. Only both together connect. */
  names: readonly (readonly [string, string])[];
  /** Says more about a record that is connected already, and connects nothing by itself. */
  weak: ReadonlySet<string>;
  /** Asks what became of earlier work. `work`: of which work it does not say. */
  history: "none" | "topic" | "work";
  /** Whole words for a search, also those that mean the same. */
  search: readonly string[];
}

export interface Request {
  message: string;
  title?: string;
  /** What the person wrote before in this discussion, the newest first. */
  earlier?: readonly string[];
  /** Everything in a project is about the project, so its name tells no two records apart. */
  projectName?: string;
  /** For an agent that also gets the messages from before, all of them say what it has to know. */
  isJoining?: boolean;
}

const lookBack = 6;
const maxFollowUp = 12;
const pointing = /\b(?:it|this|that|these|those|them|they|one|ones|both|all)\b/i;
const agreeing = /^\W*(?:yes|yep|yup|yeah|ok|okay|sure|right|great|good|nice|cool|perfect|fine|agreed|please|lets?|let['’]s|go|do|continue|and)\b/i;

function readWords(text: string, ignored: ReadonlySet<string>) {
  const own = new Set<string>();
  /** As the person wrote each of them. */
  const typed = new Map<string, string>();
  const weak = new Set<string>();
  const search = new Set<string>();
  const names: [string, string][] = [];
  const words = text.toLowerCase().normalize("NFKC").replace(/['’]s\b/g, "").split(/[^\p{L}\p{N}]+/u).filter((word) => word !== "");
  for (const [index, word] of words.entries()) {
    if (word.length < 2 || word.length > maxTermLength || common.has(word) || small.has(word)) continue;
    const term = stem(word);
    if (ignored.has(term)) continue;
    const isRequest = requests.has(term) && !(nameable.has(term) && determiners.has(words[index - 1] ?? ""));
    if (!isRequest && !generic.has(term)) {
      own.add(shared(term));
      if (!typed.has(shared(term))) typed.set(shared(term), word);
      for (const other of alikeByStem.get(term) ?? [word]) search.add(other);
      continue;
    }
    weak.add(term);
    const next = stem(words[index + 1] ?? "");
    if ((nameable.has(term) || generic.has(term)) && places.has(next) && next !== term) names.push([term, next]);
  }
  return { own, typed, weak, names, search };
}

const isAsking = (message: string) => message.includes("?") || /^\W*(?:what|when|which|who|why|how|did|do|does|has|have|was|were|is|are|show|list|tell|summari[sz]e|remind)\b/i.test(message);
/** What happens to work on its way. A question with one of these is about work, whatever else it names. */
const outcome = /\b(?:histor(?:y|ical)|previously|shipp?(?:ed)?|released?|merged|landed|reverted|approved|approvals?|implemented|implementations?|built|delivered|so far|yesterday|recently|lately|last (?:week|month|time|year))\b/i;
const outcomeWords = stemsOf("history historical previous previously ship shipped release released merge merged land landed revert reverted approve approved approval approvals implement implemented implementation implementations build built deliver delivered far yesterday recent recently late lately week month time year already work brief briefs done happen happened status any main branch");

/** Names that stand for no topic at all. */
const placeholders = new Set(["decision", "general", "rules"]);
/** One and several of the same are one name. Any other form is another word, because “merge this” is not about a topic called Merging. */
export const nameOf = (text: string) => text.toLowerCase().normalize("NFKC").replace(/['’]s\b/g, "").split(/[^\p{L}\p{N}]+/u).filter((word) => word !== "").map((word) => (word.length > 3 ? word.replace(/(?<!s)s$/, "") : word)).join(" ");

export interface NamedTopic {
  /** As it is written most often. */
  name: string;
  /** Every way in which records write it. */
  spellings: readonly string[];
}

/** The topics whose whole name is in the text. Where one name has another one in it, both count. */
export function topicsIn(text: string, topics: readonly string[]): NamedTopic[] {
  const words = ` ${nameOf(text)} `;
  const known = Map.groupBy(topics, nameOf);
  return [...known].filter(([name]) => name !== "" && !placeholders.has(name) && words.includes(` ${name} `)).map(([, spellings]) => ({ name: spellings[0]!, spellings }));
}

/** What the message is about: the topics that it names, and the words that say more than those. A short follow-up keeps the topics of the message before it. */
export function lookupOf({ message, earlier = [], projectName = "" }: Request, topics: readonly string[]): { topics: NamedTopic[]; words: ReadonlyMap<string, string>; isEarlier: boolean } {
  const ignored = new Set(wordsOf(projectName).map(stem));
  const typed = readWords(message, ignored);
  const named = topicsIn(message, topics);
  if (named.length > 0 || !isFollowUp(message, typed.own.size)) return { topics: named, words: typed.typed, isEarlier: false };
  for (const text of earlier.slice(0, lookBack)) {
    const before = readWords(text, ignored);
    const found = topicsIn(text, topics);
    if (found.length > 0) return { topics: found, words: typed.own.size > 0 ? typed.typed : before.typed, isEarlier: true };
    if (!isFollowUp(text, before.own.size)) break;
  }
  return { topics: [], words: typed.typed, isEarlier: false };
}

export interface Match<Item> {
  item: Item;
  /** Words of the message that are also in the record, the rarest first. */
  words: string[];
}

/** The records of one topic that share the most with the message. A word counts the more, the fewer of them have it. The name of the topic says nothing here, because all of them are about it. */
export function rankMatches<Item extends { text: string }>(items: readonly Item[], { spellings }: NamedTopic, words: ReadonlyMap<string, string>): Match<Item>[] {
  const own = new Set(spellings.flatMap((name) => [...recordTermsOf(name)]));
  const said = [...words].filter(([term]) => !own.has(term));
  const terms = new Map(items.map((item) => [item, recordTermsOf(item.text)]));
  const worth = new Map(said.map(([term]) => [term, Math.log(1 + items.length / Math.max(1, items.filter((item) => terms.get(item)!.has(term)).length))]));
  return items
    .map((item) => {
      const found = said.filter(([term]) => terms.get(item)!.has(term)).toSorted(([one], [other]) => worth.get(other)! - worth.get(one)!);
      return { item, words: found.map(([, word]) => word), score: found.reduce((sum, [term]) => sum + worth.get(term)!, 0) };
    })
    .filter(({ score }) => score > 0)
    .toSorted((one, other) => other.score - one.score)
    .map(({ item, words: matched }) => ({ item, words: matched }));
}

/** Asks no model. Knows only English, and a word that it does not know counts as a subject. */
export function subjectOf({ message, title = "", earlier = [], projectName = "", isJoining = false }: Request): Subject {
  const ignored = new Set(wordsOf(projectName).map(stem));
  const typed = readWords(message, ignored);
  const read = [typed];
  if (isJoining || isFollowUp(message, typed.own.size)) {
    for (const text of earlier.slice(0, lookBack)) {
      const before = readWords(text, ignored);
      read.push(before);
      // This one says what the talk is about. What came before it can be about something else.
      if (!isJoining && !isFollowUp(text, before.own.size) && before.own.size + before.names.length > 0) break;
    }
  }
  read.push(readWords(title, ignored));
  const own = new Set(read.flatMap((words) => [...words.own]));
  const isHistory = isAsking(message) && outcome.test(message);
  const isOpen = typed.names.length === 0 && [...typed.own].every((term) => outcomeWords.has(term));
  return {
    own,
    names: read.flatMap(({ names }) => names),
    weak: new Set(read.flatMap(({ weak }) => [...weak]).filter((term) => !own.has(term))),
    history: !isHistory ? "none" : isOpen ? "work" : "topic",
    search: [...new Set(read.flatMap(({ search }) => [...search]))],
  };
}

/** “Yep, let's improve those” says nothing by itself. */
const isFollowUp = (message: string, subjects: number) => subjects === 0 || (subjects <= 2 && message.trim().split(/\s+/).length <= maxFollowUp && (pointing.test(message) || agreeing.test(message)));

/** Plain words of the message, then of the title. A long message gives its last ones, because quotes stand before what the person typed. */
export function buildQuery(message: string, title: string) {
  const words = [...new Set(wordsOf(message))];
  const more = wordsOf(title).filter((word, index, all) => !words.includes(word) && all.indexOf(word) === index).slice(0, maxTitleTerms);
  return [...words.slice(-(maxTerms - more.length)), ...more].join(" ");
}
