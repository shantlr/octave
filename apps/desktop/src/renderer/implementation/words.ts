import { blocksPrompt, branchNameOf, nameOfTool, type AgentCatalog, type Implementation, type ImplementationChoice, type ImplementationStatus, type LaunchResult } from "@octave/contracts";
import { describeAgent, problems } from "../agent-choice.tsx";

/** For the row in the list. After the start, the runs of the discussion say more. */
const statusWords: Record<Exclude<ImplementationStatus, "started">, string> = {
  preparing: "Preparing",
  "setting-up": "Setting up",
  starting: "Starting",
  interrupted: "Interrupted",
  blocked: "Blocked",
  "setup-failed": "Setup failed",
  "setup-uncertain": "Setup unclear",
  "agent-refused": "No agent",
};

export function isActiveImplementation(work: Implementation) {
  return !work.isDropped && work.completion?.status !== "merged";
}

/** Undefined when nothing is left to say about its checkout. */
export function describeStatus({ status, issue, isDropped, completion }: Implementation) {
  if (completion?.status === "merging") return "Merging";
  if (completion?.status === "uncertain") return "Check merge";
  if (completion) return completion.cleanup.state === "pending" && completion.cleanup.issue ? "Cleanup pending" : "Merged";
  if (isDropped) return "Dropped";
  if (status !== "started") return statusWords[status];
  return blocksPrompt(issue) ? "Blocked" : undefined;
}

/** Why its agent gets nothing now. Undefined when it does. */
export function explainSilence({ status, issue, completion }: Implementation) {
  if (completion?.status === "merged") return `Merged into ${branchNameOf(completion.targetRef)}. Start a new implementation to go on.`;
  if (completion) return "The agent gets nothing until the merge is settled.";
  if (status !== "started") return "You can write to the agent after it has started.";
  if (issue?.code === "discarded") return "Start a new implementation to go on.";
  return blocksPrompt(issue) ? "The agent gets nothing until the checkout is ready." : undefined;
}

export const shortCommit = (commit: string) => commit.slice(0, 7);
export const scopeName = ({ scope }: Pick<Implementation, "scope">) => (scope.type === "brief" ? "Approved brief" : scope.conflict ? "Task" : "Goal");

const titles: Record<string, string> = {
  "base-moved": "The branch has moved",
  "processes-left": "A program is still running",
  "checkout-missing": "The checkout is not there any more",
  "checkout-unconfirmed": "Octave cannot tell whether the checkout is complete",
  "repository-replaced": "The repository is not the one it was",
  "writer-unconfirmed": "Check the checkout before starting",
  "storage-unavailable": "There is no place for checkouts",
  "tools-missing": "A tool of the project is missing",
  removed: "The checkout was cleaned up",
  discarded: "The worktree and branch were deleted",
};

/** The checkouts name their own words for a way out. Here, these are buttons. */
const buttonWords: [string, string][] = [
  ["use recreate", "make it again"],
  ["Use recreate", "Make it again"],
  ["use accept-checkout", "use it as it is"],
  ["use accept-repository", "confirm that below"],
  ["confirm with writer-stopped", "confirm below"],
  ["a new implementation ID", "start a new implementation"],
  ["use a new repository ID", "start from another repository"],
];
const inButtons = (message: string) => buttonWords.reduce((text, [from, to]) => text.replaceAll(from, to), message);

/** What happened, and what that means. Undefined while everything goes well. */
export function explain({ status, issue, setup, completion }: Implementation): { title: string; text: string } | undefined {
  if (status === "started" && !completion && issue?.code === "writer-unconfirmed") {
    return { title: "Another agent may still be working here", text: "You can keep prompting and the agent can edit files. Changes from two agents could overwrite each other." };
  }
  switch (status) {
    case "interrupted":
      return { title: "Octave ended while it prepared the checkout", text: "The agent got nothing. Octave looks at the checkout again before it goes on." };
    case "setup-failed":
      return { title: setup.exitCode === null ? "The setup was stopped" : `The setup failed with exit code ${setup.exitCode}`, text: "The agent gets nothing yet. What the setup did until then is still in the checkout." };
    case "setup-uncertain":
      return { title: "Octave ended while the setup ran", text: "Nobody knows how far it got, so it was not run again. The agent gets nothing yet." };
    case "agent-refused":
      return { title: "The agent did not get this", text: issue?.code === "no-agent" ? "Choose a model below." : `${problems[issue?.code as keyof typeof problems] ?? "It was not accepted."} You can change the agent below.` };
    default:
      return issue && !completion ? { title: titles[issue.code] ?? "The checkout cannot be used", text: inButtons(issue.message) } : undefined;
  }
}

export function nameChoice(choice: ImplementationChoice, { status, issue }: Implementation) {
  switch (choice) {
    case "continue":
      return status === "interrupted" ? "Continue" : status === "agent-refused" || issue?.code === "tools-missing" ? "Try again" : "Check again";
    case "stop-setup":
      return "Stop setup";
    case "retry-setup":
      return "Run setup again";
    case "skip-setup":
      return "Continue without setup";
    case "accept-base":
      return issue?.base ? `Start from ${shortCommit(issue.base)}` : "Start from there";
    case "end-processes":
      return "End the program";
    case "recreate":
      return "Make the checkout again";
    case "accept-checkout":
      return "Use it as it is";
    case "accept-repository":
      return "It is the same repository";
    case "skip-tools": {
      const names = [...new Set(issue?.tools?.map(({ name }) => nameOfTool(name)).filter(Boolean))];
      return names.length > 0 ? `Go on without ${names.join(" and ")}` : "Go on without them";
    }
    case "writer-stopped":
      return "I confirmed no agent is working here";
  }
}

/** What a choice cannot undo, where the explanation does not say so already. */
export const choiceHints: Partial<Record<ImplementationChoice, string>> = {
  "skip-tools": "The setup command and the agent then use what the machine has.",
  "writer-stopped": "Confirmation clears this warning without stopping any programs.",
};

const refusals: Partial<Record<Extract<LaunchResult, { status: "rejected" }>["reason"], string>> = {
  ...problems,
  "unknown-brief": "This brief is not there any more.",
  "unknown-discussion": "This discussion is not there any more.",
  "unknown-repository": "This repository does not belong to the project any more. Choose another one.",
  "branch-unsaved": "Nobody has saved the shared branch yet. Choose it under Plan destination.",
  "branch-taken": "A branch with the planned name exists by now, and was left as it is. Use it or enter another name under Plan destination.",
  "branch-missing": "The shared branch is not there. Choose another one under Plan destination.",
  "branch-failed": "Git could not create the shared branch. Look at the repository, or try another name under Plan destination.",
  "main-missing": "This repository has no local branch main to create the shared branch from.",
  "main-moved": "main has moved since this opened, so nothing was created. Look at the start again.",
  "feature-merging": "The shared branch is on its way into main. Try again in a moment.",
  "launch-conflict": "This was started already. You find it in the project.",
  "storage-unavailable": "Octave cannot use its folder for checkouts. Look at the free space of the disk, then start Octave again.",
  "runner-unavailable": "This runner is unavailable. Check Settings or choose another runner.",
};

export function explainLaunch(result: LaunchResult | undefined) {
  return (result?.status === "rejected" && refusals[result.reason]) || "Nothing was started. Try again.";
}

export const describeWorker = (catalog: AgentCatalog, { agent }: Pick<Implementation, "agent">) => describeAgent(catalog, agent);
