import type { WorkspaceData } from "../workspace-state.ts";
import { findSelectionProblem, type AgentSelection } from "@octave/contracts";
import { useEffect, useState } from "react";
import { explainNoAgents, problems } from "../agent-choice.tsx";
import type { PlannedBranch } from "../implementation/launch-branches.ts";
import { findPlaceProblem, useLaunchRepository } from "../implementation/launch-repository.tsx";
import { useSetupCommand, useSetupOffer } from "../implementation/setup-offer.tsx";
import { explainLaunch } from "../implementation/words.ts";
import { useLaunchRunner } from "../runner-choice.tsx";
import { useSlow } from "../use-slow.ts";
import type { Approval } from "./use-approval.ts";

interface Options {
  workspace: WorkspaceData;
  /** The project of the discussion first. */
  projectIds: string[];
  /** Where a plan sends the work. Nobody chooses that here. */
  planned?: PlannedBranch | undefined;
  /** Where several briefs usually meet, as long as the repository has it. */
  suggestedRef?: string | undefined;
  agent: AgentSelection | null;
  disabled: boolean;
  /** There is a brief that can start. Until then, nothing has to be known about its place. */
  isReady: boolean;
  onOpen: (discussionId: string) => void;
}

/** Where a brief is implemented and with which settings, for every kind of brief. It starts the work as well. */
export function useLaunch({ workspace, projectIds, planned, suggestedRef, agent, disabled, isReady, onOpen }: Options) {
  // One for each opening, so a second click or a lost answer cannot start a second implementation.
  const [launchId] = useState(() => `launch-${crypto.randomUUID()}`);
  const [isStarting, setStarting] = useState(false);
  const [failure, setFailure] = useState({ text: "", choices: "" });
  const locked = disabled || isStarting;
  const choice = useLaunchRepository(workspace, projectIds, planned, suggestedRef);
  const { repository, base, refreshing } = choice;
  const project = workspace.projects.find(({ id }) => id === (repository?.projectId ?? projectIds[0]));
  useEffect(() => void window.octave.refreshCatalog().catch(() => {}), []);

  const [selection, select] = useState(agent);
  const agentProblem = selection && findSelectionProblem(workspace.catalog, selection);
  // A choice belongs to a project. One from before there is a repository goes to the project of the one that is chosen then.
  const [permissions, setPermissions] = useState<Record<string, boolean>>({});
  const permission = permissions[repository?.projectId ?? ""] ?? permissions[""];
  const runner = useLaunchRunner(workspace, project?.id ?? projectIds[0]!, "implementation", locked, { compact: true, isForEveryProject: true });

  const isRemote = runner.runner !== "local";
  const needsSetup = isReady && isRemote && base !== undefined && !project?.setupCommand;
  const setup = useSetupCommand(repository?.id, project?.setupCommand ?? base?.setupCommand);
  const offer = useSetupOffer(repository?.id, needsSetup && project?.setupCommand === undefined && !setup.visible, locked);

  const place = findPlaceProblem(choice);
  const isChecking = useSlow(refreshing);
  const agentReason = () => {
    if (selection && !agentProblem) return "";
    return explainNoAgents(workspace.catalog) ?? (agentProblem ? problems[agentProblem] : "Choose a model.");
  };
  /** What is missing, one thing at a time and in the order of the modal. */
  const missing = place?.text || (agentProblem || !selection ? agentReason() || "Checking this Mac for agents." : "") || runner.problem;
  const canStart = !locked && !missing && !refreshing && choice.launch !== undefined;

  /** A failure says something about these choices. With others, it is out of date. */
  const choices = JSON.stringify([repository?.id, planned ? null : [choice.branch?.ref, choice.target?.ref], runner.runner, selection]);
  const fail = (text: string) => setFailure({ text, choices });

  const start = async (approve: () => Promise<Approval>) => {
    const { launch } = choice;
    if (!canStart || !launch || !selection) return;
    setStarting(true);
    fail("");
    const approval = await approve();
    const result = approval.status === "approved" ? await window.octave.implementations.launch({
      launchId, source: { type: "brief", revisionId: approval.revisionId }, ...launch, selection, runner: runner.runner,
      ...(permission !== undefined && { autoPermissions: permission }),
      setupCommand: isRemote ? setup.value.trim() || offer.command : base?.setupCommand ?? null,
    }).catch(() => undefined) : undefined;
    if (result?.status === "accepted") return onOpen(result.discussionId);
    setStarting(false);
    if (approval.status === "failed") return fail(approval.problem);
    fail(planned && result?.status === "rejected" && result.reason === "unknown-brief" ? "The plan changed just now, so nothing was started. Check the brief and try again." : explainLaunch(result));
    // What is on screen may no longer be where a launch would start.
    if (planned && result?.status === "rejected") choice.lookAgain();
  };

  return {
    choice,
    project,
    projectId: projectIds[0]!,
    runner,
    isRemote,
    locked,
    isStarting,
    canStart,
    start,
    /** What the person has to choose before anything can start. */
    missing,
    checking: isChecking ? "Checking branches…" : "",
    /** Why the last start did not work. */
    failure: failure.choices === choices ? failure.text : "",
    isMissing: { repository: place?.part === "repository", start: place?.part === "start", target: place?.part === "target", model: !selection || !!agentProblem },
    selection,
    select,
    isAuto: permission ?? !!project?.autoPermissions,
    setAuto: (isAuto: boolean) => setPermissions((before) => ({ ...before, [repository?.projectId ?? ""]: isAuto })),
    onOpen,
    setup: { ...setup, isShown: needsSetup, offer: offer.field },
  };
}

export type Launch = ReturnType<typeof useLaunch>;
