import type { AgentDefault, OctieTemplate, OctieText } from "@octave/contracts";

export const labels = { name: "Octie name", role: "Role", read: "What to read", instructions: "Instructions", result: "What to return" };
export type Field = keyof OctieText;
export const fields = Object.keys(labels) as Field[];
export type Draft = Omit<OctieTemplate, "model"> & { model: AgentDefault };
export interface Change { field: Field; before: string; after: string; state: "pending" | "applied" | "undone" | "declined" }
export interface Session {
  draft: Draft;
  source?: string;
  names: string[];
  manual: Partial<Record<Field, boolean>>;
  messages: { user: boolean; text: string; choices?: string[]; changes?: Change[] }[];
  input: string;
  target: Field | "";
}

export function start(model: AgentDefault, template?: OctieTemplate, source?: string): Session {
  return {
    draft: template ?? { id: crypto.randomUUID(), model, name: "", role: "", read: "", instructions: "", result: "",
      schedule: { days: [1,2,3,4,5], start: "09:00", end: "17:00", interval: 0 } },
    ...(source && { source }), names: ["Scout", "Fern", "Remy"], input: "", target: "",
    manual: template ? Object.fromEntries(fields.map(key => [key, true])) : {},
    messages: [{ user: false, text: source ? "I’ll read the source session for context." : template ? "What would you like to change?" : "What would you like your Octie to do?" }],
  };
}

export function applyReply(session: Session, sent: Session, answer: string): Session {
  const data = JSON.parse(answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1));
  if (!data || typeof data.reply !== "string") throw new Error("Missing reply");
  const draft = { ...session.draft };
  const changes: Change[] = [];
  for (const field of fields) {
    if (sent.target && sent.target !== field) continue;
    const before = draft[field];
    const after = data.changes?.[field];
    if (typeof after !== "string" || before === after) continue;
    const pending = session.manual[field] || before !== sent.draft[field];
    changes.push({ field, before, after, state: pending ? "pending" : "applied" });
    if (!pending) draft[field] = after;
  }
  const names = Array.isArray(data.names) ? data.names.filter((n: unknown) => typeof n === "string" && n.trim()).slice(0,3) : [];
  const choices = Array.isArray(data.choices) ? data.choices.filter((choice: unknown) => typeof choice === "string" && choice.trim()).slice(0,3) : [];
  return { ...session, draft, names: names.length ? names : session.names,
    messages: [...session.messages, { user: false, text: data.reply, choices, changes }] };
}

export function decide(session: Session, item: Change, action: "accept" | "keep" | "undo"): Session {
  const next = structuredClone(session);
  const index = session.messages.findIndex(m => m.changes?.includes(item));
  const change = next.messages[index]!.changes![session.messages[index]!.changes!.indexOf(item)]!;
  const { field, before, after } = change;
  const current = next.draft[field];
  if (action === "keep") change.state = "declined";
  if (action === "accept") {
    change.before = current;
    next.draft[field] = after;
    change.state = "applied";
    delete next.manual[field];
  }
  if (action === "undo") {
    change.state = "undone";
    if (current === after) next.draft[field] = before;
    else if (after && current.includes(after) && current.indexOf(after) === current.lastIndexOf(after)) {
      next.draft[field] = current.replace(after, () => before);
    } else {
      next.messages.push({ user: false, text: "This field changed again. Compare your current text before restoring.",
        changes: [{ field, before: current, after: before, state: "pending" }] });
    }
    next.manual[field] = true;
  }
  return next;
}

export async function readSource(id: string, bridge: Pick<import("@octave/contracts").OctaveBridge, "getHistory">,
  cache = new Map<number | null, { text: string; older: number | null }>()) {
  let before: number | null = null;
  const pages:string[] = [];
  const seen = new Set<number>();
  do {
    let page = cache.get(before);
    if (!page) {
      const response: import("@octave/contracts").HistoryResult = await bridge.getHistory(id, before);
      if (response.status !== "loaded") throw new Error("Cannot read the source session");
      page = { text: response.page.entries.map(e => e.role + ": " + e.text).join("\n"), older: response.page.older };
      cache.set(before, page);
    }
    pages.push(page.text);
    before = page.older;
    if (before !== null) {
      if (seen.has(before)) throw new Error("Repeated history page");
      seen.add(before);
    }
  } while (before !== null);
  return pages.reverse().join("\n");
}
