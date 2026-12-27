/** A pause this long starts a new word when an option is searched by typing. */
const typingPause = 500;

/** Finds an option of a list by the first letters of its name. */
export class Typeahead {
  #text = "";
  #at = 0;

  reset() {
    this.#text = "";
  }

  /** A space then belongs to the name, and does not choose. */
  isTyping(at: number) {
    return this.#text !== "" && at - this.#at <= typingPause;
  }

  /** The position of the option to go to, or -1. An option without a name here is passed over. */
  find(character: string, at: number, names: (string | undefined)[], current: number) {
    this.#text = (at - this.#at > typingPause ? "" : this.#text) + character.toLowerCase();
    this.#at = at;
    // The same letter again goes to the next option that starts with it.
    const isRepeated = [...this.#text].every((other) => other === this.#text[0]);
    const start = isRepeated ? current + 1 : Math.max(current, 0);
    const wanted = isRepeated ? this.#text[0]! : this.#text;
    const order = names.map((_, index) => (start + index) % names.length);
    return order.find((index) => names[index]?.toLowerCase().startsWith(wanted)) ?? -1;
  }
}
