import type { AgentTool } from "../agent.ts";

/** A mockup as an agent and a person name it. */
export interface Variant {
  id: string;
  letter: string;
  label: string;
  title: string;
  /** `null` for a page that is no file. */
  path: string | null;
  isSetAside: boolean;
  isApproved: boolean;
  /** It only pictures a step of a flow. */
  isContext: boolean;
  /** Set while the last decision about it was the person's own, made in the Studio. */
  choice: { after: number; waiting: string[] } | undefined;
}

export const setAsideTool = "set_aside_mockups";

const names = (description: string) => ({ type: "array", maxItems: 50, items: { type: "string", minLength: 1, maxLength: 300 }, description });

export function mockupTool(call: AgentTool["call"]): AgentTool {
  return {
    name: setAsideTool,
    title: "Set aside mockups",
    description: `Mark Studio mockups that the person has moved on from, or bring some back into consideration. A mark deletes and approves nothing, and the person can undo it.
Use it without being asked, in the same turn, as soon as the discussion shows a direction: the person drops a mockup, picks one, or goes on to refine one of several competing alternatives. Then set aside the alternatives that compete with it.
Leave out what the person still compares or has not decided, mockups of other screens, earlier versions of the direction that goes on, and approved mockups. A question about one mockup or praise for a detail is no direction yet.
Name each mockup by its label, such as "A1", or by its folder, such as "calm-list/v1". A letter alone, such as "A", means all versions of that direction.`,
    inputSchema: {
      type: "object",
      properties: {
        setAside: names("Mockups that are out of consideration now."),
        bringBack: names("Mockups that the person considers again."),
        newFeedback: { type: "string", minLength: 3, maxLength: 500, description: "Only for a mockup that the person set aside or brought back in the Studio themselves: their exact words, written after that, which say that this mockup is out or in again. Words about another mockup do not count." },
      },
      additionalProperties: false,
    },
    onOffered() {},
    call,
  };
}

const folderOf = (name: string) => name.replace(/^(?:\.\/)?studio\//, "").replace(/\/(?:index\.html|design\.json)?$/, "");

/** Agents change quotation marks and spaces. */
const plain = (text: string) => text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim().toLowerCase();

function find(variants: readonly Variant[], name: string) {
  const label = name.trim().toUpperCase();
  const exact = variants.filter((variant) => variant.label === label || (variant.path !== null && variant.path === folderOf(name.trim())));
  return exact.length > 0 ? exact : variants.filter(({ letter }) => letter === label);
}

/**
 * What an agent may change of what it asked for. A choice that the person made in the Studio stands until the agent can quote
 * what they wrote about it since then. `messagesSince` has those messages.
 */
export function readChange(input: unknown, variants: readonly Variant[], messagesSince: (choice: NonNullable<Variant["choice"]>) => string[]) {
  const changes = new Map<string, { id: string; isSetAside: boolean }>();
  const problems: string[] = [];
  const { setAside = [], bringBack = [], newFeedback = "", ...rest } = (input ?? {}) as Record<string, unknown>;
  const isList = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 50 && value.every((name) => typeof name === "string");
  if (typeof input !== "object" || Array.isArray(input) || Object.keys(rest).length > 0 || !isList(setAside) || !isList(bringBack) || typeof newFeedback !== "string" || setAside.length + bringBack.length === 0) {
    return { changes: [], problems: ["Nothing was changed. Name the mockups in setAside or bringBack, as lists of labels."] };
  }
  const quote = plain(newFeedback);
  for (const [list, isSetAside] of [[setAside, true], [bringBack, false]] as const) {
    for (const name of list) {
      const found = find(variants, name);
      if (found.length === 0) problems.push(`There is no mockup ${JSON.stringify(name)}.`);
      for (const { id, label, isApproved, choice, ...variant } of found) {
        if (changes.has(id) && changes.get(id)!.isSetAside !== isSetAside) problems.push(`${label} stands in both lists. It is set aside.`);
        else if (variant.isSetAside === isSetAside) continue;
        else if (isSetAside && isApproved) problems.push(`${label} is approved, so only the person can take it out.`);
        else if (choice && (quote.length < 3 || !messagesSince(choice).some((text) => plain(text).includes(quote)))) {
          problems.push(`The person ${isSetAside ? "brought" : "set"} ${label} ${isSetAside ? "back" : "aside"} themselves in the Studio. If they have written since then that ${label} itself is ${isSetAside ? "out" : "wanted again"}, call again now with those exact words in newFeedback. Otherwise it stays like that, because going on with another mockup is no reason to change it.`);
        }
        else changes.set(id, { id, isSetAside });
      }
    }
  }
  return { changes: [...changes.values()], problems };
}

const maxListed = 40;

export function variantNote(variants: readonly Variant[]) {
  if (variants.length < 2) return undefined;
  const listed = variants.slice(-maxListed);
  const lines = listed.map(({ label, path, title, isSetAside, isApproved, isContext, choice }) => {
    const state = isApproved ? "approved" : isSetAside ? (choice ? `set aside by the person. If the message below wants ${label} itself back, bring it back and quote those words in newFeedback` : "set aside") : choice ? `brought back by the person, so it stays while others are refined. If the message below says that ${label} itself is out, set it aside and quote those words in newFeedback` : isContext ? "context, shows the flow without a change" : "in consideration";
    return `${label} · ${path === null ? "no file" : `./studio/${path}`} · ${JSON.stringify(title.slice(0, 80))} · ${state}`;
  });
  return [
    `Mockups in the Studio${listed.length < variants.length ? `, the newest ${listed.length} of ${variants.length}` : ""}. When the message below drops one or goes on with one of several alternatives, call ${setAsideTool} for the others in this turn, as the Studio skill says. While the person still compares them, leave them.`,
    ...lines,
  ].join("\n");
}
