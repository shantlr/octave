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

interface Words {
  title: string;
  detail: string;
}

const checking = "Checking local main…";
const checkFailed = "Local main could not be checked.";

/** The headline of the page and the line below it. A check that runs or failed leaves the result of the one before in sight. */
export function describeUpdate(state: UpdateState, comparison: UpdateComparison | undefined, { isChecking, hasCheckFailed }: { isChecking: boolean; hasCheckFailed: boolean }): Words {
  if (state.status === "running") return { title: phaseLabels[state.phase], detail: `Building from local main · ${shortRevision(state.revision)}` };
  if (state.status === "failed") return { title: isChecking ? `Update failed · ${checking}` : "Update failed", detail: state.message };
  if (!comparison) return hasCheckFailed && !isChecking ? { title: "Updates are unavailable", detail: checkFailed } : { title: checking, detail: "Comparing it with the installed build." };
  const result = describeComparison(comparison);
  if (!isChecking && !hasCheckFailed) return result;
  return { title: `Last check · ${result.title}`, detail: isChecking ? checking : checkFailed };
}

function describeComparison(comparison: UpdateComparison): Words {
  if (comparison.main === null) return { title: "Updates are unavailable", detail: comparison.problem ?? "Local main could not be read." };
  if (comparison.relation === "same") return { title: "Octave is up to date", detail: "Installed build matches local main." };
  if (comparison.relation === "different") return { title: "Update available", detail: "Local main has a different history than the installed build." };
  return { title: "Update available", detail: `Local main is ${countCommits(comparison.ahead)} ahead.` };
}
