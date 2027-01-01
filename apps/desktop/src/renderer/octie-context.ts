import { maxMessageLength, type AgentSelection, type OctaveBridge } from "@octave/contracts";
import { readSource, type Session } from "./octie-draft.ts";

export class ContextError extends Error {}

// Count encoded characters, leaving space for the envelope. Prefer turn
// boundaries, but a single turn can itself exceed the command limit.
function* chunks(text: string) {
  const limit = Math.floor(maxMessageLength / 2);
  while (text.length) {
    let end = Math.min(text.length, limit);
    while (JSON.stringify(text.slice(0, end)).length > limit) end = Math.floor(end * 0.9);
    if (end < text.length) {
      const line = text.lastIndexOf("\n", end - 1);
      if (line > end / 2) end = line + 1;
      if (/[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
    }
    yield text.slice(0, end);
    // Keep a decision that straddles a hard cut intelligible on the next page.
    const overlap = end < text.length && text[end - 1] !== "\n" ? 256 : 0;
    text = text.slice(end - overlap);
  }
}

// One cache per open draft. Only completed pages survive a failed attempt.
export function templateContext(sourceId?: string) {
  const pages = new Map<number | null, { text: string; older: number | null }>();
  const notes = new Map<string, string>();
  let source: string | undefined;
  return async (bridge: Pick<OctaveBridge, "askOctie" | "getHistory">, session: Session,
    selection: AgentSelection, request: string) => {
    const { draft, target, messages } = session;
    const tooLong = () => new ContextError("The draft and request leave too little room for history. Shorten them and try again.");
    function ask(text: string) {
      if (text.length > maxMessageLength) throw tooLong();
      return bridge.askOctie(text, selection);
    }
    const turns = messages.map(m => [m.user ? "user" : "assistant", m.text]);
    const encode = (source: string, conversation: string[][]) =>
      JSON.stringify({ source, conversation, draft, target, request });
    const room = maxMessageLength - encode("", []).length;
    if (room < 0) throw tooLong();
    try {
      source ??= sourceId ? await readSource(sourceId, bridge, pages) : "";
    } catch {
      throw new ContextError("Couldn’t load the source discussion. Your draft is unchanged. Try again.");
    }
    function fullPrompt(context: string) {
      if (context.length + messages.reduce((size, m) => size + m.text.length, 0) > room) return;
      const text = encode(context, turns);
      return text.length <= maxMessageLength ? text : undefined;
    }
    const direct = fullPrompt(source);
    if (direct) return ask(direct);

    async function summarize(history: string, kind: string) {
      const result = [];
      for (const historyPage of chunks(history)) {
        const page = JSON.stringify({ historyPage, kind });
        const key = JSON.stringify(selection) + page;
        let summary = notes.get(key);
        if (!summary) {
          const answer = await ask(page);
          const data = JSON.parse(answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1));
          if (data?.overflow) throw new ContextError("Too many decisions to summarize safely. Try a shorter source discussion.");
          if (typeof data?.notes !== "string" || !data.notes.trim()) throw new Error("Missing history notes");
          summary = String(data.notes);
          notes.set(key, summary);
        }
        result.push(summary);
      }
      return result.join("\n");
    }

    // Keep recent turns verbatim. Source notes are independent of the
    // current request so corrections never require rereading the discussion.
    let context = source;
    if (source && (source.length > 8000 || encode(source, []).length > maxMessageLength)) {
      context = await summarize(source, "source discussion");
      const compact = fullPrompt(context);
      if (compact) return ask(compact);
    }
    const recent: string[][] = [];
    let remaining = Math.min(12000, Math.floor(room / 2));
    while (turns.length) {
      remaining -= JSON.stringify(turns.at(-1)).length + 1;
      if (remaining < 0) break;
      recent.unshift(turns.pop()!);
    }
    let history = turns.map(([role, text]) => role + ": " + text).join("\n");
    if (history) history = await summarize(history, "earlier template conversation");
    for (;;) {
      const prompt = encode(context, history ? [["history notes", history], ...recent] : recent);
      if (prompt.length <= maxMessageLength) return ask(prompt);
      const previous = context.length + history.length;
      if (context.length >= history.length) context = await summarize(context, "source notes");
      else history = await summarize(history, "template notes");
      if (context.length + history.length >= previous) throw tooLong();
    }
  };
}
