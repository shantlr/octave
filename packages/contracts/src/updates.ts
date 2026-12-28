/** What rebuilding the installed app goes through, in this order. */
export const updatePhases = ["preparing", "building", "verifying", "restarting"] as const;
export type UpdatePhase = (typeof updatePhases)[number];

export type UpdateState =
  | { status: "idle" }
  | { status: "running"; phase: UpdatePhase; /** The commit of local main that is being built. */ revision: string }
  /** This is the app that an update has just opened. */
  | { status: "restarted" }
  | { status: "failed"; message: string; /** Without one, nothing was run. */ hasLog: boolean };

/** The installed build beside local main. Safe to display: it names no folder. */
export interface UpdateComparison {
  installed: string;
  /** `null` when the checkout or its main branch is not there. */
  main: string | null;
  relation: "same" | "ahead" | "different";
  /** How many commits main is ahead. Merges only count when there is nothing else. */
  ahead: number;
  /** The newest of them, newest first. */
  commits: { revision: string; subject: string }[];
  /** Why main cannot be built right now, as a sentence. */
  problem: string | null;
}

export interface UpdateOverview {
  state: UpdateState;
  comparison: UpdateComparison;
}

export type UpdateCommand = { type: "update.look" } | { type: "update.start" } | { type: "update.open-log" };

export interface UpdateResults {
  "update.look": UpdateOverview | null;
  /** How it goes arrives as events. */
  "update.start": null;
  "update.open-log": { status: "opened" | "failed" };
}

export interface UpdatesBridge {
  look(): Promise<UpdateOverview | null>;
  start(): Promise<null>;
  openLog(): Promise<UpdateResults["update.open-log"]>;
  onChange(listener: (state: UpdateState) => void): () => void;
}
