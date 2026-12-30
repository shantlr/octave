export interface InventoryItem {
  /** As the agent sees it. */
  name: string;
  title?: string;
  /** Missing when nobody provided one. */
  description?: string;
  source: "octave" | "agent";
}

/**
 * Why a list can miss something.
 * - `built-in-unreported`: the agent says nothing about its own tools, so none of them are listed.
 * - `built-in-configured`: the same, but Octave chose which of them the session has. Those are listed.
 * - `octave-tools-unloaded`: the agent has not asked for the tools of Octave.
 * - `skills-unconfirmed`: the agent lists skills as commands for the person, also some that it cannot use itself.
 * - `skills-unreported`: the agent could not list its skills.
 */
export type InventoryGap = "built-in-unreported" | "built-in-configured" | "octave-tools-unloaded" | "skills-unconfirmed" | "skills-unreported";

/** Only what is confirmed. The list is complete when there are no gaps, so an empty one then means that there is nothing. */
export interface InventoryList {
  items: InventoryItem[];
  gaps: InventoryGap[];
}

/** What one agent session gives its agent, whether it was used or not. */
export interface SessionInventory {
  tools: InventoryList;
  skills: InventoryList;
}

export type InventoryResult =
  | { status: "loaded"; inventory: SessionInventory }
  /** The next message to this agent starts a session. Until then, nobody knows what that will have. */
  | { status: "not-started" }
  | { status: "starting" }
  /** The session is from before Octave kept this, or its agent never said. */
  | { status: "unrecorded" }
  | { status: "rejected"; reason: "unknown-discussion" };
