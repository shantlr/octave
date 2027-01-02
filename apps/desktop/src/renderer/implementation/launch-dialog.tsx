import { Opal } from "../ui/opal.tsx";
import type { WorkspaceData } from "../workspace-state.ts";
import { useAttachments } from "../attachments.tsx";
import { useDraft, useWorkspaceStore } from "../workspace.ts";
import { branchNameOf, findSelectionProblem, maxGoalLength, maxSetupLength, type AgentDefault } from "@octave/contracts";
import { useRef, useState } from "react";
import { explainNoAgents, problems } from "../agent-choice.tsx";
import { useLaunchRunner } from "../runner-choice.tsx";
import { ModelFields } from "../model-choice.tsx";
import { Dialog, Icon } from "../controls.tsx";
import { Form } from "../ui/form.tsx";
import { SubmitButton } from "../ui/submit-button.tsx";
import "./implementation.css";
import { Permissions } from "./permissions.tsx";
import { LaunchRepositoryFields, useLaunchRepository } from "./launch-repository.tsx";
import { useSetupCommand, useSetupOffer } from "./setup-offer.tsx";
import { explainLaunch } from "./words.ts";

/** Where a small fix was asked for, and the projects whose repositories can be meant. */
export interface LaunchIntent {
  discussionId: string | null;
  projectIds: string[];
}

interface LaunchDialogProps {
  intent: LaunchIntent;
  /** Applies unless another one is chosen here. */
  agent: AgentDefault;
  workspace: WorkspaceData;
  disabled: boolean;
  onLaunched: (discussionId: string) => void;
  onClose: () => void;
}

/** Starts a quick fix. A brief starts in the Handoff. */
export function LaunchDialog({ intent, agent, workspace, disabled, onLaunched, onClose }: LaunchDialogProps) {
  // One for each opening, so a second click or a lost answer cannot start a second implementation.
  const [launchId] = useState(() => `launch-${crypto.randomUUID()}`);
  /** The goal stays with the place where it was asked for. */
  const place = { type: "quick-fix", projectId: intent.projectIds[0]!, discussionId: intent.discussionId } as const;
  const draft = useDraft(place);
  const clearSubmitted = useWorkspaceStore((state) => state.clearSubmitted);
  /** What is on its way. It stays on screen while the dialog fades out, after the draft was cleared. */
  const [submitted, setSubmitted] = useState<string>();
  const isStarting = submitted !== undefined;
  const goal = submitted ?? draft.text;
  const choice = useLaunchRepository(workspace, intent.projectIds);
  const { repositories, repository, base, branch, target, launch } = choice;
  const project = workspace.projects.find(({ id }) => id === repository?.projectId);
  const [permissions, setPermissions] = useState<{ projectId: string; auto: boolean }>();
  const autoPermissions = permissions && permissions.projectId === project?.id ? permissions.auto : undefined;
  const [selection, setSelection] = useState(agent);
  const agentProblem = selection ? findSelectionProblem(workspace.catalog, selection) : undefined;
  const setup = useSetupCommand(repository?.id, project?.setupCommand ?? base?.setupCommand);
  const [problem, setProblem] = useState("");
  const goalField = useRef<HTMLTextAreaElement>(null);
  const attachments = useAttachments(goalField, place, goal, maxGoalLength, draft.edit, disabled || isStarting);
  const runner = useLaunchRunner(workspace, project?.id ?? intent.projectIds[0]!, "implementation", disabled || isStarting);
  const offer = useSetupOffer(repository?.id, runner.runner !== "local" && base !== undefined && project?.setupCommand === undefined && !setup.visible, disabled || isStarting);
  const canStart = !runner.problem && !attachments.saving && !disabled && !isStarting && launch !== undefined && selection !== null && !agentProblem && goal.trim() !== "";

  const start = async () => {
    if (!canStart) return;
    setSubmitted(goal);
    const result = await window.octave.implementations.launch({ launchId, runner: runner.runner, source: { type: "goal", goal: goal.trim(), discussionId: intent.discussionId }, ...launch, selection, ...(autoPermissions !== undefined && { autoPermissions }), setupCommand: setup.value.trim() || offer.command }, { place, text: goal }).catch(() => undefined);
    if (result?.status === "accepted") {
      clearSubmitted(place, goal);
      return onLaunched(result.discussionId);
    }
    setProblem(explainLaunch(result));
    setSubmitted(undefined);
  };

  const missing = () => {
    if (problem) return problem;
    if (draft.problem) return draft.problem;
    if (repositories.length > 0 && !repository) return "Choose a repository.";
    if (choice.refreshing) return "";
    if (choice.missingRef !== null) return `The local branch ${branchNameOf(choice.missingRef)} is no longer available. Choose where to start.`;
    else if (base && !branch) return "Choose a branch to start from.";
    else if (base && !target) return "Choose a branch to merge into.";
    if (!selection || agentProblem) {
      const noAgents = explainNoAgents(workspace.catalog);
      if (noAgents !== undefined) return noAgents;
    }
    if (!selection) return "Choose a model.";
    return agentProblem ? problems[agentProblem] : "";
  };

  return (
    <Dialog label="Quick fix" className="editor launch" isChanged={goal.trim() !== "" || setup.changed} onClose={onClose}>
      <Form onSubmit={start}>
        <h2>Quick fix</h2>
        <p className="lead">For something small. The agent gets this goal, and nothing else from the discussion.</p>
        <label className="field-label" htmlFor="launch-goal">
          Goal
        </label>
        <textarea ref={goalField} {...attachments.events} id="launch-goal" rows={3} autoFocus readOnly={isStarting} maxLength={attachments.maxLength} placeholder="What should be different afterwards?" value={attachments.body} onChange={({ target }) => attachments.edit(target.value)} />
        {attachments.list}
        {attachments.controls}
        {attachments.error}

        <div className="launch-fields">
          <LaunchRepositoryFields choice={choice} projectId={intent.projectIds[0]!} />
          {runner.picker}
          {project && <Permissions key={project.id} project={project} draft={autoPermissions} onDraft={(auto) => setPermissions({ projectId: project.id, auto })} disabled={disabled || isStarting} />}
          <ModelFields label="Model" catalog={workspace.catalog} pins={workspace.pinnedModels} value={selection} disabled={disabled || isStarting} onChange={setSelection} />
          {setup.visible ? (
            <div>
              <div className="field">
                <label htmlFor="launch-setup">Setup command</label>
                <input id="launch-setup" autoFocus={setup.autoFocus} autoComplete="off" spellCheck={false} maxLength={maxSetupLength} placeholder="pnpm install" value={setup.value} onChange={({ target }) => setup.edit(target.value)} />
              </div>
              <p className="launch-hint">Runs once in the new checkout before the agent starts, with the same rights as in your terminal. Leave it empty for none.</p>
            </div>
          ) : (
            <button type="button" className="quiet add-setup" disabled={!base} onClick={setup.open}>
              <Icon name="plus" /> Setup command <small>optional</small>
            </button>
          )}
          {offer.field}
        </div>
        <footer>
          <span role="alert" className="opal-region">
            <Opal waiting={choice.refreshing && !choice.look && !runner.problem && !problem} label="Checking branches" />
            {runner.problem || missing()}
          </span>
          <button type="button" className="quiet" onClick={onClose}>
            Cancel
          </button>
          <SubmitButton type="submit" workingText="Starting" disabled={!canStart}>
            Start
          </SubmitButton>
        </footer>
      </Form>
    </Dialog>
  );
}
