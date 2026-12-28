import type { UpdateComparison, UpdatePhase, UpdateState } from "@octave/contracts";

export const phaseLabels: Record<UpdatePhase, string> = {
  preparing: "Preparing dependencies…",
  building: "Building Octave…",
  verifying: "Verifying the app…",
  restarting: "Restarting Octave…",
};

/** Not a measurement. Building takes the longest by far. */
export const progress: Record<UpdatePhase, number> = { preparing: 18, building: 58, verifying: 83, restarting: 100 };

export const shortRevision = (revision: string) => revision.slice(0, 7);

export const isUpdateAvailable = (state: UpdateState, comparison: UpdateComparison | undefined) => state.status !== "running" && comparison !== undefined && comparison.main !== null && comparison.relation !== "same";

const countCommits = (count: number) => `${count} ${count === 1 ? "commit" : "commits"}`;

/** What the shortcut in the sidebar says. Undefined when there is nothing to update to. */
export function updateHint(state: UpdateState, comparison: UpdateComparison | undefined) {
  if (!isUpdateAvailable(state, comparison)) return undefined;
  return comparison?.relation === "ahead" && comparison.ahead > 0 ? `Update available · ${countCommits(comparison.ahead)}` : "Update available";
}

/** The headline of the page and the line below it. */
export function describeUpdate(state: UpdateState, comparison: UpdateComparison | undefined): { title: string; detail: string } {
  if (state.status === "running") return { title: phaseLabels[state.phase], detail: `Building from local main · ${shortRevision(state.revision)}` };
  if (state.status === "failed") return { title: "Update failed", detail: state.message };
  if (!comparison) return { title: "Checking local main…", detail: "Comparing it with the installed build." };
  if (comparison.main === null) return { title: "Updates are unavailable", detail: comparison.problem ?? "Local main could not be read." };
  if (comparison.relation === "same") return { title: "Octave is up to date", detail: "Installed build matches local main." };
  if (comparison.relation === "different") return { title: "Update available", detail: "Local main has a different history than the installed build." };
  return { title: "Update available", detail: `Local main is ${countCommits(comparison.ahead)} ahead.` };
}
