import type { IdeaSource } from "@octave/contracts";
import { useEffect, useRef } from "react";
import { bringIntoView, type ThreadAccess } from "../passage-layout.ts";
import { paint, rangeBetween, readText, type RenderedText } from "../passages.ts";
import type { SourceJump } from "./use-ideas.ts";

/** Letters and digits only, because the Markdown around the words is not on screen. */
function findWords(rendered: RenderedText, quote: string) {
  const isWord = /[\p{L}\p{N}]/u;
  const places: number[] = [];
  let letters = "";
  for (let at = 0; at < rendered.text.length; at += 1) {
    if (!isWord.test(rendered.text[at]!)) continue;
    letters += rendered.text[at];
    places.push(at);
  }
  const wanted = [...quote].filter((letter) => isWord.test(letter)).join("");
  const start = wanted === "" ? -1 : letters.indexOf(wanted);
  if (start === -1) return undefined;
  const end = places[start + wanted.length - 1]! + 1;
  const mark = /[^\p{L}\p{N}]*$/u.exec(quote)![0];
  return rangeBetween(rendered, places[start]!, rendered.text.startsWith(mark, end) ? end + mark.length : end);
}

function findRange(message: Element, { quote, start }: IdeaSource) {
  const rendered = readText(message);
  const isExact = start !== null && quote !== "" && rendered.text.slice(start, start + quote.length) === quote;
  return isExact ? rangeBetween(rendered, start, start + quote.length) : findWords(rendered, quote);
}

/** Goes to a passage, through older messages if necessary, and marks it until the next click. */
export function useSourceJump(thread: ThreadAccess, jump: SourceJump | undefined, onDone: () => void) {
  const clear = useRef<() => void>(undefined);

  useEffect(() => {
    if (!jump) return;
    const { source } = jump;
    if (source.entryId === null) return onDone();
    const message = thread.ref.current!.querySelector(`[data-message="${CSS.escape(source.entryId)}"]`);
    if (message) {
      const range = findRange(message.querySelector("[data-testid=reply-text], .bubble") ?? message, source);
      const whole = document.createRange();
      whole.selectNodeContents(message);
      bringIntoView(thread, range ?? whole);
      clear.current?.();
      clear.current = range && paint("source", [range]);
      return onDone();
    }
    if (thread.older === null) return onDone();
    let isCurrent = true;
    void thread.loadOlder().then((isLoaded) => {
      if (!isLoaded && isCurrent) onDone();
    });
    return () => {
      isCurrent = false;
    };
  }, [jump, thread.older]);

  useEffect(() => {
    const forget = () => {
      clear.current?.();
      clear.current = undefined;
    };
    document.addEventListener("pointerdown", forget);
    return () => {
      document.removeEventListener("pointerdown", forget);
      forget();
    };
  }, []);
}
