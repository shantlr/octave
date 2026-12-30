import { startupStages } from "@octave/core/startup";

/** What a launch works on until a person can work, in this order. `core` is the process itself, and `window` the page in it. */
export const launchStages = ["core", ...startupStages, "window", "workspace"] as const;
export type LaunchStage = (typeof launchStages)[number];

/** Without any progress for this long, a launch counts as stuck. One that goes on may take as long as it needs. */
const defaultPatience = 60_000;

interface Options {
  patience?: number | undefined;
  onStage?: (stage: LaunchStage, durationMs: number) => void;
  onStalled: (stage: LaunchStage) => void;
}

/**
 * Follows one launch to its only end: usable or failed. Nothing that comes later changes that, so a late answer cannot bring a
 * launch back that was given up.
 */
export class LaunchWatch {
  readonly #options: Options;
  readonly #patience: number;
  readonly #tick: number;
  readonly #startedAt = performance.now();
  #timer: NodeJS.Timeout | undefined;
  #state: "starting" | "usable" | "failed" | "ended" = "starting";
  #stage: LaunchStage = "core";
  #step = 0;
  #stageAt = performance.now();
  #idle = 0;
  #lastTick = performance.now();

  constructor(options: Options) {
    this.#options = options;
    this.#patience = options.patience ?? defaultPatience;
    this.#tick = Math.min(1000, this.#patience / 10);
    this.#timer = setInterval(() => this.#look(), this.#tick);
  }

  get stage() {
    return this.#stage;
  }

  get state() {
    return this.#state;
  }

  /** Only a later stage, or a higher step of the same one, is progress. A repeated report is not. */
  progress(stage: LaunchStage, step = 0) {
    if (this.#state !== "starting") return;
    const difference = launchStages.indexOf(stage) - launchStages.indexOf(this.#stage);
    if (difference < 0 || (difference === 0 && step <= this.#step)) return;
    if (difference > 0) this.#endStage();
    this.#stage = stage;
    this.#step = step;
    this.#idle = 0;
  }

  /** A person can work. Returns false when the launch is over already. */
  succeed() {
    return this.#end("usable");
  }

  /** Returns false when the launch is over already. */
  fail() {
    return this.#end("failed");
  }

  /** The person quits, so it no longer matters. */
  close() {
    this.#end("ended");
  }

  get durationMs() {
    return Math.round(performance.now() - this.#startedAt);
  }

  #end(state: "usable" | "failed" | "ended") {
    if (this.#state !== "starting") return false;
    this.#state = state;
    clearInterval(this.#timer);
    this.#endStage();
    return true;
  }

  #endStage() {
    const now = performance.now();
    this.#options.onStage?.(this.#stage, Math.round(now - this.#stageAt));
    this.#stageAt = now;
  }

  #look() {
    const now = performance.now();
    // A computer that slept, or a main process that was busy, gave the others no time either.
    this.#idle += Math.min(now - this.#lastTick, 2 * this.#tick);
    this.#lastTick = now;
    if (this.#idle < this.#patience) return;
    const stage = this.#stage;
    if (this.fail()) this.#options.onStalled(stage);
  }
}

const doings: Record<LaunchStage, string> = {
  core: "starting its core",
  storage: "opening its storage",
  services: "starting its services",
  recovery: "taking up the work of the last time",
  window: "opening its window",
  workspace: "loading your workspace",
};

const reasons: Record<string, string> = {
  "database-in-use": "Another Octave still uses this profile. Quit it first, then open Octave again.",
  "database-newer-than-app": "This profile was last used with a newer Octave. Open it with that version, or update this one.",
  "database-damaged": "Octave found damage in its database and changed nothing. Bring back a backup of the profile, or ask for help before you go on.",
  "storage-unavailable": "Octave cannot read or write its database reliably. Look at the free space of the disk and its permissions, then open Octave again.",
};

/** For the person, without a path or anything private. */
export function explainFailure(failure: { stalled: LaunchStage } | { code: string }) {
  if ("stalled" in failure) return `Octave made no more progress while it was ${doings[failure.stalled]}, so it stopped. Your work is saved, and agents that were at work go on. Open Octave again to retry.`;
  return reasons[failure.code] ?? `Octave could not open this profile (${failure.code}). Your work is saved. Open Octave again to retry.`;
}
