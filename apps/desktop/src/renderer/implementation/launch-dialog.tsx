import { Opal } from "../ui/opal.tsx";
import type { WorkspaceData } from "../workspace-state.ts";
import { useAttachments } from "../attachments.tsx";
import { useDraft, useWorkspaceStore } from "../workspace.ts";
import { branchNameOf, findSelectionProblem, maxGoalLength, maxSetupLength, type AgentDefault, type BriefRevision, type LaunchSource } from "@octave/contracts";
import { useEffect, useRef, useState } from "react";
import { explainNoAgents, problems } from "../agent-choice.tsx";
import { useLaunchRunner } from "../runner-choice.tsx";
import { ModelFields } from "../model-choice.tsx";
import { ModelPicker } from "../model-picker.tsx";
import { Dialog, Icon } from "../controls.tsx";
import { Form } from "../ui/form.tsx";
import { SubmitButton } from "../ui/submit-button.tsx";
import "./implementation.css";
import { Permissions } from "./permissions.tsx";
import { LaunchRepositoryFields, useLaunchRepository } from "./launch-repository.tsx";
import { plannedBranch } from "./launch-branches.ts";
import { useSetupOffer } from "./setup-offer.tsx";
import { StartedFrom } from "./started-from.tsx";
import { explainLaunch } from "./words.ts";

/** What is about to be implemented, and the projects whose repositories can be meant. */
export type LaunchIntent = { type: "brief"; revision: BriefRevision; projectIds: string[] } | { type: "goal"; discussionId: string | null; projectIds: string[] };

interface LaunchDialogProps {
  initialPermissions?: { projectId: string; auto: boolean } | undefined;
  /** Chosen in Handoff. Undefined while the default applies. */
  initialRunner?: string | undefined;
  intent: LaunchIntent;
  /** Applies unless another one is chosen here. */
  agent: AgentDefault;
  workspace: WorkspaceData;
  disabled: boolean;
  onLaunched: (discussionId: string) => void;
  onClose: () => void;
}

/** Everything that a launch needs. What is known already is only shown. */
export function LaunchDialog({ initialPermissions, initialRunner, intent, agent, workspace, disabled, onLaunched, onClose }: LaunchDialogProps) {
  // One for each opening, so a second click or a lost answer cannot start a second implementation.
  const [launchId] = useState(() => `launch-${crypto.randomUUID()}`);
  /** An approved brief has no goal to write, and a quick fix keeps its own for the place where it was asked for. */
  const place = { type: "quick-fix", projectId: intent.projectIds[0]!, discussionId: intent.type === "goal" ? intent.discussionId : null } as const;
  const draft = useDraft(place);
  const clearSubmitted = useWorkspaceStore((state) => state.clearSubmitted);
  /** What is on its way. It stays on screen while the dialog fades out, after the draft was cleared. */
  const [submitted, setSubmitted] = useState<string>();
  const isStarting = submitted !== undefined;
  const prepared = intent.type === "brief" && intent.revision.artifacts.some(ref => ref.kind === "outcome" && ref.briefType === "experiment");
  const goal = submitted ?? draft.text;
  const plan = intent.type === "brief" && workspace.briefs[intent.revision.discussionId]?.plan;
  const planned = plan ? plannedBranch(plan, workspace.features.find(({ id }) => intent.type === "brief" && id === intent.revision.discussionId)) : undefined;
  const choice = useLaunchRepository(workspace, intent.projectIds, planned);
  const { repositories, repository, base, branch, target, launch } = choice;
  const project = workspace.projects.find(({ id }) => id === repository?.projectId);
  const [permissions, setPermissions] = useState<{ projectId: string; auto: boolean } | undefined>(initialPermissions);
  const autoPermissions = permissions && permissions.projectId === project?.id ? permissions.auto : undefined;
  useEffect(() => {
    if (intent.type === "brief") void window.octave.refreshCatalog().catch(() => {});
  }, [intent.type]);
  const [selection, setSelection] = useState(agent);
  const agentProblem = selection ? findSelectionProblem(workspace.catalog, selection) : undefined;
  const setup = useSetupCommand(repository?.id, project?.setupCommand ?? base?.setupCommand);
  const [problem, setProblem] = useState("");
  const goalField = useRef<HTMLTextAreaElement>(null);
  const attachments = useAttachments(goalField, place, goal, maxGoalLength, draft.edit, disabled || isStarting);
  const runner = useLaunchRunner(workspace, project?.id ?? intent.projectIds[0]!, "implementation", disabled || isStarting, { initial: initialRunner });
  const offer = useSetupOffer(repository?.id, runner.runner !== "local" && base !== undefined && project?.setupCommand === undefined && !setup.visible, disabled || isStarting);
  const canStart = !runner.problem && (!planned || planned.isShared || (branch?.ref === planned.ref && target?.ref === planned.ref)) && !attachments.saving && !disabled && !isStarting && launch !== undefined && selection !== null && !agentProblem && (intent.type === "brief" || goal.trim() !== "");
  const earlier = intent.type === "brief" ? workspace.implementations.filter(({ scope }) => scope.type === "brief" && scope.revisionId === intent.revision.id) : [];

  const start = async () => {
    if (!canStart) return;
    setSubmitted(goal);
    const source: LaunchSource = intent.type === "brief" ? { type: "brief", revisionId: intent.revision.id } : { type: "goal", goal: goal.trim(), discussionId: intent.discussionId };
    const result = await window.octave.implementations.launch({ launchId, runner: runner.runner, source, ...launch, selection, ...(autoPermissions !== undefined && { autoPermissions }), setupCommand: intent.type === "brief" && runner.runner === "local" ? base?.setupCommand ?? null : setup.value.trim() || offer.command }, intent.type === "goal" ? { place, text: goal } : undefined).catch(() => undefined);
    if (result?.status === "accepted") {
      if (intent.type === "goal") clearSubmitted(place, goal);
      return onLaunched(result.discussionId);
    }
    setProblem(explainLaunch(result));
    // What is on screen is no longer where a launch would start.
    if (result?.status === "rejected" && planned?.isShared) choice.lookAgain();
    setSubmitted(undefined);
  };

  const missing = () => {
    if (problem) return problem;
    if (intent.type === "goal" && draft.problem) return draft.problem;
    if (repositories.length > 0 && !repository) return "Choose a repository.";
    if (choice.refreshing) return "";
    if (planned?.isShared && choice.repository) {
      if (choice.shared && "problem" in choice.shared) return choice.shared.problem;
    } else if (choice.missingRef !== null) return `The local branch ${branchNameOf(choice.missingRef)} is no longer available. Choose where to start.`;
    else if (base && !branch) return "Choose a branch to start from.";
    else if (planned && branch && (branch.ref !== planned.ref || target?.ref !== planned.ref)) return "Start and merge into " + branchNameOf(planned.ref) + " for this brief.";
    else if (base && !target) return "Choose a branch to merge into.";
    if (!selection || agentProblem) {
      const noAgents = explainNoAgents(workspace.catalog);
      if (noAgents !== undefined) return noAgents;
    }
    if (!selection) return "Choose a model.";
    return agentProblem ? problems[agentProblem] : "";
  };

  return (
    <Dialog label={prepared ? "Start experiment" : intent.type === "brief" ? "Implement now" : "Quick fix"} pickers={intent.type === "brief"} className={intent.type === "brief" ? "editor launch brief-launch" : "editor launch"} isChanged={(intent.type === "goal" && goal.trim() !== "") || setup.changed} onClose={onClose}>
      <Form onSubmit={() => intent.type === "goal" ? start() : undefined}>
        <h2>{prepared ? "Start experiment?" : intent.type === "brief" ? "Implement now" : "Quick fix"}</h2>
        {prepared && intent.type === "brief" ? <div className="lead">
          <strong>{intent.revision.title} · Ready {intent.revision.number}</strong>
          <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: "17vh", overflow: "auto" }} tabIndex={0}>{intent.revision.markdown.replace(/^# .*\n\nProject: .*\n\n## Goal\n\n/, "").replace(/^## /gm, "")}</div>
        </div> : intent.type === "brief" ? (
          <p className="lead">
            “{intent.revision.title}”, Ready {intent.revision.number}. The agent gets exactly this brief.
          </p>
        ) : (
          <>
            <p className="lead">For something small. The agent gets this goal, and nothing else from the discussion.</p>
            <label className="field-label" htmlFor="launch-goal">
              Goal
            </label>
            <textarea ref={goalField} {...attachments.events} id="launch-goal" rows={3} autoFocus readOnly={isStarting} maxLength={attachments.maxLength} placeholder="What should be different afterwards?" value={attachments.body} onChange={({ target }) => attachments.edit(target.value)} />
            {attachments.list}
            {attachments.controls}
            {attachments.error}
          </>
        )}
        {earlier.length > 0 && <StartedFrom implementations={earlier} workspace={workspace} onOpen={onLaunched} />}

        <div className="launch-fields">
          <LaunchRepositoryFields remote={runner.runner !== "local"} brief={intent.type === "brief"} choice={choice} projectId={intent.projectIds[0]!} />
          {intent.type === "brief" && <div className="field">
            <span>Model</span>
            <div className="launch-model">
              <ModelPicker variant="field" shortcut label="Model" catalog={workspace.catalog} pins={workspace.pinnedModels}
                value={selection} disabled={disabled || isStarting} onChange={(model) => setSelection({ ...model, thinkingId: null })} />
            </div>
          </div>}
          {runner.picker}
          {project && <Permissions key={project.id} project={project} draft={autoPermissions} onDraft={(auto) => setPermissions({ projectId: project.id, auto })} disabled={disabled || isStarting} />}
          {intent.type === "goal" && <ModelFields label="Model" catalog={workspace.catalog} pins={workspace.pinnedModels} value={selection} disabled={disabled || isStarting} onChange={setSelection} />}
          {(intent.type === "goal" || (runner.runner !== "local" && !project?.setupCommand)) && (setup.visible ? (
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
          ))}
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
          <SubmitButton type={intent.type === "brief" ? "button" : "submit"} title={prepared ? "Start experiment" : intent.type === "brief" ? `Implement “${intent.revision.title}”` : undefined} onClick={intent.type === "brief" ? start : undefined} workingText="Starting" disabled={!canStart}>
            {prepared ? "Start experiment" : "Start"}
          </SubmitButton>
        </footer>
      </Form>
    </Dialog>
  );
}

function useSetupCommand(repositoryId: string | undefined, saved: string | null | undefined) {
  const [edits, setEdits] = useState(() => new Map<string, string>());
  const [opened, setOpened] = useState<string>();
  const draft = repositoryId === undefined ? undefined : edits.get(repositoryId);
  const value = draft ?? saved ?? "";
  const autoFocus = repositoryId !== undefined && opened === repositoryId;
  return {
    value,
    autoFocus,
    changed: edits.size > 0,
    visible: autoFocus || draft !== undefined || value !== "",
    open: () => setOpened(repositoryId),
    edit(command: string) {
      if (repositoryId !== undefined) setEdits((current) => new Map(current).set(repositoryId, command));
    },
  };
}
