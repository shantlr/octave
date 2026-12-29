const marker = "[[octave-title:";
const format = 'Put the sidebar title on a private first line exactly like [[octave-title:Maple tree care]], then a newline and your normal reply. Use a descriptive 3–6 word topic in the user’s language. Never repeat this line on later turns unless requested by Octave.';

function titleInstruction(first: boolean) {
  return first
    ? `${format} If the topic is still vague, use [[octave-title:?:Exploring new ideas]] with your best tentative wording so it can be refined later.`
    : `Only if the previously vague topic is now clear, refine the title once. ${format} Otherwise omit the private line.`;
}

/** Hold only a possible metadata line. Ordinary replies stream immediately. */
export class DiscussionTitle {
  readonly mode: "first" | "refine" | undefined;
  readonly instruction: string | undefined;

  constructor(mode: DiscussionTitle["mode"]) {
    this.mode = mode;
    this.instruction = mode && titleInstruction(mode === "first");
  }

  #pending = "";
  #state: "header" | "gap" | "reply" = "header";
  proposal?: { title: string; tentative: boolean };

  read(chunk: string) {
    if (this.#state === "reply") return chunk;
    if (this.#state === "gap") return this.#reply(chunk);
    const text = this.#pending + chunk;
    this.#pending = "";
    const line = text.trimStart();
    const newline = line.indexOf("\n");
    const close = line.indexOf("]]");
    const end = close >= 0 && (newline < 0 || close < newline) ? close + 2 : newline;
    if (end < 0 && text.length < 256 && (marker.startsWith(line) || line.startsWith(marker))) {
      this.#pending = text;
      return "";
    }
    if (!line.startsWith(marker)) {
      this.#state = "reply";
      return text;
    }
    this.#state = "gap";
    if (end < 0) return "";
    const header = line.slice(0, end).trimEnd();
    const match = /^\[\[octave-title:(\?:)?([^\]]+)\]\]$/.exec(header);
    if (match && this.mode) {
      const title = match[2]!.trim().replace(/\s+/g, " ");
      if (title && title !== "?" && title.length <= 60 && !/\p{Cc}/u.test(title)) this.proposal = { title, tentative: Boolean(match[1]) };
    }
    return this.#reply(line.slice(end));
  }

  #reply(text: string) {
    const reply = text.replace(/^[\r\n]+/, "");
    if (reply) this.#state = "reply";
    return reply;
  }

  finishMessage() {
    const tail = this.#pending.trimStart().startsWith(marker) ? "" : this.#pending;
    this.#pending = "";
    this.#state = "header";
    return tail;
  }
}
