import type { InventoryGap, InventoryItem, InventoryList, InventoryResult, SessionInventory } from "@octave/contracts";

export type Category = keyof SessionInventory;
export const categories: readonly Category[] = ["tools", "skills"];
export const names: Record<Category, string> = { tools: "Tools", skills: "Skills" };

/** A number alone would pass for all there is. */
export const countOf = (category: Category, { items, gaps }: InventoryList) => `${names[category]} · ${items.length}${gaps.length > 0 ? " known" : ""}`;

export function explainGap(gap: InventoryGap, agent: string) {
  switch (gap) {
    case "built-in-unreported":
      return `${agent} does not report its built-in tools, so it has more than those listed.`;
    case "built-in-configured":
      return `${agent} does not report its tools. These are the ones that Octave set up, so there may be more.`;
    case "octave-tools-unloaded":
      return `${agent} has not loaded the tools from Octave in this session.`;
    case "skills-unconfirmed":
      return `${agent} lists more skills as commands, but does not say which of them it can use.`;
    case "skills-unreported":
      return `${agent} did not report its skills in this session.`;
  }
}

/** Set while there is no list to show. Never reads like an empty one. */
export function explainMissing(status: Exclude<InventoryResult["status"], "loaded"> | "failed", agent: string) {
  switch (status) {
    case "not-started":
      return `Not known yet. ${agent} starts its session with your next message, and its tools and skills appear here then.`;
    case "starting":
      return `${agent} is starting its session. Its tools and skills appear here in a moment.`;
    case "unrecorded":
      return `Octave has no list for this session yet. If ${agent} reports one, it appears with your next message.`;
    case "rejected":
    case "failed":
      return "The list could not be read. Close this and open it again.";
  }
}

export const explainEmpty = (category: Category, { gaps }: InventoryList, agent: string) =>
  gaps.length > 0 ? `No ${category} are confirmed for this session.` : `${agent} has no ${category} in this session.`;

export interface Group {
  heading: string;
  items: InventoryItem[];
}

/** By where they come from, in the order of the list. */
export function groupsOf(items: readonly InventoryItem[], prefix = ""): Group[] {
  const sources = { octave: "Octave", agent: "Built-in" };
  return (Object.keys(sources) as InventoryItem["source"][]).flatMap((source) => {
    const own = items.filter((item) => item.source === source);
    return own.length > 0 ? [{ heading: prefix + sources[source], items: own }] : [];
  });
}

/** Every word has to occur, in any order. */
export function search(inventory: SessionInventory, query: string): Record<Category, InventoryItem[]> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matching = ({ items }: InventoryList) => items.filter(({ name, title = "", description = "" }) => {
    const text = `${name} ${title} ${description}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return { tools: matching(inventory.tools), skills: matching(inventory.skills) };
}

export function describeMatches(count: number, inventory: SessionInventory) {
  const matches = count === 0 ? "No matches" : count === 1 ? "1 match" : `${count} matches`;
  const incomplete = categories.filter((category) => inventory[category].gaps.length > 0);
  if (incomplete.length === 0) return matches;
  return `${matches} among known tools and skills. The list of ${incomplete.join(" and ")} is incomplete.`;
}
