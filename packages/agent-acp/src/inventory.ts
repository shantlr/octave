import type { InventoryItem, InventoryList, SessionInventory } from "@octave/contracts";
import type { AgentTool } from "@octave/core";
import type { AvailableCommand } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { SuppliedSkill } from "./instructions.ts";
import type { Provider } from "./providers.ts";

interface Evidence {
  provider: Provider;
  /** The skills in the instructions that the session was opened with. */
  skills: readonly SuppliedSkill[];
  tools: readonly Pick<AgentTool, "name" | "title" | "description">[];
  /** The agent has asked for the tools of Octave. */
  hasLoadedTools: boolean;
  /** What the agent offers the person. Undefined when it did not say. */
  commands: readonly Pick<AvailableCommand, "name">[] | undefined;
}

/** What an open session gives its agent, from what is certain about it. Earlier tool calls and installed files prove nothing. */
export function takeInventory({ provider, skills, tools, hasLoadedTools, commands }: Evidence): SessionInventory {
  const builtIn = configuredTools(provider);
  const octave = hasLoadedTools ? tools.map(({ name, title, description }): InventoryItem => ({ name, title, description, source: "octave" })) : [];
  return {
    tools: {
      items: [...octave, ...(builtIn ?? []).map((name): InventoryItem => ({ name, source: "agent" }))],
      gaps: [builtIn ? "built-in-configured" : "built-in-unreported", ...(tools.length > 0 && !hasLoadedTools ? ["octave-tools-unloaded" as const] : [])],
    },
    skills: {
      items: skills.map(({ name, description }) => ({ name, description, source: "octave" })),
      gaps: skillGaps(builtIn, commands),
    },
  };
}

/** Claude Code gets exactly these from Octave, and the session does not open without them. Codex has no such setting. */
function configuredTools({ sessionMeta }: Provider) {
  const { claudeCode } = (sessionMeta ?? {}) as { claudeCode?: { options?: { tools?: string[] } } };
  return claudeCode?.options?.tools;
}

function skillGaps(builtIn: string[] | undefined, commands: Evidence["commands"]): InventoryList["gaps"] {
  // Claude Code loads skills only with this tool. It still lists them as commands without it, and those are for the person.
  if (builtIn) return builtIn.includes("Skill") ? ["skills-unconfirmed"] : [];
  if (!commands) return ["skills-unreported"];
  // Codex marks its skills like this. It also lists those that are turned off, or that its model is not told about.
  return commands.some(({ name }) => name.startsWith("$")) ? ["skills-unconfirmed"] : [];
}
