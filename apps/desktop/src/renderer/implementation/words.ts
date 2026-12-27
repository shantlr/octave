import { branchNameOf, choicesFor, type AgentCatalog, type Implementation, type ImplementationChoice, type ImplementationStatus, type LaunchResult, type WorkspaceSnapshot } from "@octave/contracts";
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

/** Undefined when nothing is left to say about its checkout. */
export function describeStatus({ status, issue, isDropped, completion }: Implementation) {
  if (completion?.status === "merging") return "Merging";
  if (completion?.status === "uncertain") return "Check merge";
  if (completion) return completion.cleanup.state === "pending" && completion.cleanup.issue ? "Cleanup pending" : "Merged";
  if (isDropped) return "Dropped";
  if (status !== "started") return statusWords[status];
  return issue ? "Blocked" : undefined;
}

/** It does not go on by itself. */
export function needsPerson(implementation: Implementation) {
  const { completion } = implementation;
  if (completion) return completion.status === "uncertain" || (completion.cleanup.state === "pending" && completion.cleanup.issue !== null);
  return !implementation.isDropped && implementation.status !== "setting-up" && choicesFor(implementation).length > 0;
}

/** Why its agent gets nothing now. Undefined when it does. */
export function explainSilence({ status, issue, completion }: Implementation) {
  if (completion?.status === "merged") return `Merged into ${branchNameOf(completion.targetRef)}. Start a new implementation to go on.`;
  if (completion) return "The agent gets nothing until the merge is settled.";
  if (status !== "started") return "You can write to the agent after it has started.";
  return issue ? "The agent gets nothing until the checkout is ready." : undefined;
}

export const shortCommit = (commit: string) => commit.slice(0, 7);
/** The full names of the branches of all implementations. None of them can be a destination. */
export const ownBranchesOf = ({ implementations }: Pick<WorkspaceSnapshot, "implementations">) => new Set(implementations.flatMap(({ branch }) => (branch === null ? [] : [`refs/heads/${branch}`])));
export const scopeName = ({ scope }: Pick<Implementation, "scope">) => (scope.type === "brief" ? "Approved brief" : "Goal");

const titles: Record<string, string> = {
  "base-moved": "The branch has moved",
  "processes-left": "A program is still running",
  "checkout-missing": "The checkout is not there any more",
  "checkout-unconfirmed": "Octave cannot tell whether the checkout is complete",
  "repository-replaced": "The repository is not the one it was",
  "writer-unconfirmed": "Check the checkout before continuing",
  "storage-unavailable": "There is no place for checkouts",
  removed: "The checkout was cleaned up",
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
  switch (status) {
    case "interrupted":
      return { title: "Octave ended while it prepared the checkout", text: "The agent got nothing. Octave looks at the checkout again before it goes on." };
    case "setup-failed":
      return { title: setup.exitCode === null ? "The setup was stopped" : `The setup failed with exit code ${setup.exitCode}`, text: "The agent gets nothing yet. What the setup did until then is still in the checkout." };
    case "setup-uncertain":
      return { title: "Octave ended while the setup ran", text: "Nobody knows how far it got, so it was not run again. The agent gets nothing yet." };
    case "agent-refused":
      return { title: "The agent did not get this", text: issue?.code === "no-agent" ? "Choose an agent below." : `${problems[issue?.code as keyof typeof problems] ?? "It was not accepted."} You can change the agent below.` };
    default:
      return issue && !completion ? { title: titles[issue.code] ?? "The checkout cannot be used", text: inButtons(issue.message) } : undefined;
  }
}

export function nameChoice(choice: ImplementationChoice, { status, issue }: Implementation) {
  switch (choice) {
    case "continue":
      return status === "interrupted" ? "Continue" : status === "agent-refused" ? "Try again" : "Check again";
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
    case "writer-stopped":
      return "I confirmed no agent is working here";
  }
}

/** What a choice cannot undo, where the explanation does not say so already. */
export const choiceHints: Partial<Record<ImplementationChoice, string>> = {
  "writer-stopped": "This unlocks the checkout without stopping any programs. Two writers can overwrite each other’s work.",
};

const refusals: Partial<Record<Extract<LaunchResult, { status: "rejected" }>["reason"], string>> = {
  ...problems,
  "unknown-brief": "This brief is not there any more.",
  "unknown-discussion": "This discussion is not there any more.",
  "unknown-repository": "This repository does not belong to the project any more. Choose another one.",
  "launch-conflict": "This was started already. You find it in the project.",
  "storage-unavailable": "Octave cannot use its folder for checkouts. Look at the free space of the disk, then start Octave again.",
};

export function explainLaunch(result: LaunchResult | undefined) {
  return (result?.status === "rejected" && refusals[result.reason]) || "Nothing was started. Try again.";
}

export const describeWorker = (catalog: AgentCatalog, { agent }: Pick<Implementation, "agent">) => describeAgent(catalog, agent);
