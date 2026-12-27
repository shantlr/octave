import { useAttachments } from "../attachments.tsx";
import { branchNameOf, findSelectionProblem, maxGoalLength, maxSetupLength, type AgentDefault, type BriefRevision, type ImplementationResults, type LaunchSource, type ProjectRepository, type WorkspaceSnapshot } from "@octave/contracts";
import { useEffect, useRef, useState } from "react";
import { AgentFields, describeAgent, problems } from "../agent-choice.tsx";
import { Dialog, Icon } from "../controls.tsx";
import { repositoryProblems } from "../review/review-text.ts";
import { Select } from "../select.tsx";
import { isSendShortcut } from "../shortcuts.ts";
import "./implementation.css";
import { Permissions } from "./permissions.tsx";
import { StartedFrom } from "./started-from.tsx";
import { explainLaunch, ownBranchesOf, shortCommit } from "./words.ts";

/** What is about to be implemented, and the projects whose repositories can be meant. */
export type LaunchIntent = { type: "brief"; revision: BriefRevision; projectIds: string[] } | { type: "goal"; discussionId: string | null; projectIds: string[] };

type Look = ImplementationResults["implementation.look"];

interface LaunchDialogProps {
  intent: LaunchIntent;
  /** Applies unless another one is chosen here. */
  agent: AgentDefault;
  workspace: WorkspaceSnapshot;
  disabled: boolean;
  onLaunched: (discussionId: string) => void;
  onClose: () => void;
}

const times = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Everything that a launch needs. What is known already is only shown. */
export function LaunchDialog({ intent, agent, workspace, disabled, onLaunched, onClose }: LaunchDialogProps) {
  // One for each opening, so a second click or a lost answer cannot start a second implementation.
  const [launchId] = useState(() => `launch-${crypto.randomUUID()}`);
  const [goal, setGoal] = useState("");
  const repositories = workspace.repositories.filter(({ projectId }) => intent.projectIds.includes(projectId));
  const [chosenId, setChosenId] = useState(() => workspace.implementations.findLast(({ repositoryId }) => repositories.some(({ id }) => id === repositoryId))?.repositoryId);
  const repository = repositories.length === 1 ? repositories[0] : repositories.find(({ id }) => id === chosenId);
  const project = workspace.projects.find(({ id }) => id === repository?.projectId);
  const [permissions, setPermissions] = useState<{ projectId: string; auto: boolean }>();
  const autoPermissions = permissions && permissions.projectId === project?.id ? permissions.auto : undefined;
  const look = useBase(repository?.id);
  const base = look?.status === "found" ? look.base : undefined;
  const [chosenRef, setChosenRef] = useState<{ repositoryId: string; ref: string }>();
  // The branch of the settings comes first. When it is gone, the person chooses, and no other one takes its place.
  const configuredRef = repository?.delivery?.targetRef ?? null;
  const isConfiguredMissing = base !== undefined && configuredRef !== null && !base.branches.some(({ ref }) => ref === configuredRef);
  const chosen = chosenRef?.repositoryId === repository?.id ? chosenRef?.ref : undefined;
  const branch = base?.branches.find(({ ref }) => ref === chosen) ?? base?.branches.find(({ ref, isCurrent }) => (configuredRef === null ? isCurrent : ref === configuredRef));
  const ownBranches = ownBranchesOf(workspace);
  const targets = base?.branches.filter(({ ref }) => !ownBranches.has(ref)) ?? [];
  const [chosenTarget, setChosenTarget] = useState<{ repositoryId: string; ref: string }>();
  const wantedTarget = (chosenTarget?.repositoryId === repository?.id ? chosenTarget?.ref : undefined) ?? configuredRef ?? branch?.ref;
  const target = targets.find(({ ref }) => ref === wantedTarget);
  const [selection, setSelection] = useState(agent);
  const agentProblem = selection ? findSelectionProblem(workspace.catalog, selection) : undefined;
  const [isAgentOpen, setIsAgentOpen] = useState(!agent || findSelectionProblem(workspace.catalog, agent) !== undefined);
  const [typedSetup, setTypedSetup] = useState<string>();
  const setup = typedSetup ?? base?.setupCommand ?? "";
  const [isSetupOpen, setIsSetupOpen] = useState(false);
  const [problem, setProblem] = useState("");
  const [isStarting, setIsStarting] = useState(false);
  const goalField = useRef<HTMLTextAreaElement>(null);
  const attachments = useAttachments(goalField, goal, maxGoalLength, setGoal, disabled || isStarting);
  const canStart = !attachments.saving && !disabled && !isStarting && repository !== undefined && branch !== undefined && target !== undefined && selection !== null && !agentProblem && (intent.type === "brief" || goal.trim() !== "");
  const earlier = intent.type === "brief" ? workspace.implementations.filter(({ scope }) => scope.type === "brief" && scope.revisionId === intent.revision.id) : [];

  const start = async () => {
    if (!canStart) return;
    setIsStarting(true);
    const source: LaunchSource = intent.type === "brief" ? { type: "brief", revisionId: intent.revision.id } : { type: "goal", goal: goal.trim(), discussionId: intent.discussionId };
    const result = await window.octave.implementations.launch({ launchId, source, repositoryId: repository.id, baseRef: branch.ref, base: branch.commit, targetRef: target.ref, selection, ...(autoPermissions !== undefined && { autoPermissions }), setupCommand: setup.trim() || null }).catch(() => undefined);
    if (result?.status === "accepted") return onLaunched(result.discussionId);
    setProblem(explainLaunch(result));
    setIsStarting(false);
  };

  const missing = () => {
    if (problem) return problem;
    if (repositories.length > 0 && !repository) return "Choose a repository.";
    if (base && !branch) return "Choose a branch to start from.";
    if (base && !target) return "Choose a branch to merge into.";
    if (!selection) return "Choose an agent.";
    return agentProblem ? problems[agentProblem] : "";
  };

  return (
    <Dialog label={intent.type === "brief" ? "Implement now" : "Quick fix"} className="editor launch" isChanged={goal.trim() !== "" || typedSetup !== undefined} onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void start();
        }}
      >
        <h2>{intent.type === "brief" ? "Implement now" : "Quick fix"}</h2>
        {intent.type === "brief" ? (
          <p className="lead">
            “{intent.revision.title}”, Ready {intent.revision.number}. The agent gets exactly this brief.
          </p>
        ) : (
          <>
            <p className="lead">For something small. The agent gets this goal, and nothing else from the discussion.</p>
            <label className="field-label" htmlFor="launch-goal">
              Goal
            </label>
            <textarea ref={goalField} {...attachments.events} id="launch-goal" rows={3} autoFocus maxLength={attachments.maxLength} placeholder="What should be different afterwards?" value={attachments.body} onChange={({ target }) => attachments.edit(target.value)} onKeyDown={(event) => isSendShortcut(event) && void start()} />
            {attachments.chips}
            {attachments.controls}
          </>
        )}
        {earlier.length > 0 && <StartedFrom implementations={earlier} workspace={workspace} onOpen={onLaunched} />}

        <div className="launch-fields">
          {repositories.length === 0 ? (
            <AddRepository projectId={intent.projectIds[0]!} />
          ) : repositories.length === 1 ? (
            <div className="field">
              <span>Repository</span>
              <span className="fixed" title={repository!.path}>
                {repository!.name}
              </span>
            </div>
          ) : (
            <Select label="Repository" value={repository?.id ?? ""} options={[...(repository ? [] : [{ value: "", label: "Choose…", disabled: true }]), ...repositories.map((option) => ({ value: option.id, label: nameOf(option, repositories), description: option.path }))]} onChange={setChosenId} />
          )}
          {repository && (
            <div>
              {base && (
                <Select
                  label="Start from"
                  value={branch?.ref ?? ""}
                  options={[...(branch ? [] : [{ value: "", label: "Choose…", disabled: true }]), ...base.branches.map(({ ref, name, commit, subject }) => ({ value: ref, label: `${name} · ${shortCommit(commit)}`, description: subject }))]}
                  onChange={(ref) => setChosenRef({ repositoryId: repository.id, ref })}
                />
              )}
              <div className="launch-base">
                {look?.status === "rejected" && <p role="alert">{repositoryProblems[look.reason]}</p>}
                {isConfiguredMissing && !branch && base.branches.length > 0 && <p role="alert">The settings of the project name {branchNameOf(configuredRef)}, but there is no such local branch. Choose where to start.</p>}
                {base?.branches.length === 0 && <p role="alert">This repository has no commit on a local branch yet. Commit something first.</p>}
                {branch && (
                  <>
                    <p title={branch.subject}>
                      {branch.subject} <small>{times.format(new Date(branch.committedAt))}</small>
                    </p>
                    <p className="stays-out">{describeEdits(base!.editedFiles, repository.name)}</p>
                  </>
                )}
              </div>
            </div>
          )}
          {repository && base && base.branches.length > 0 && (
            <Select
              label="Merge into"
              value={target?.ref ?? ""}
              options={[...(target ? [] : [{ value: "", label: "Choose…", disabled: true }]), ...targets.map(({ ref, name }) => ({ value: ref, label: name }))]}
              onChange={(ref) => setChosenTarget({ repositoryId: repository.id, ref })}
            />
          )}
          {project && <Permissions key={project.id} project={project} draft={autoPermissions} onDraft={(auto) => setPermissions({ projectId: project.id, auto })} disabled={disabled || isStarting} />}
          {isAgentOpen ? (
            <AgentFields catalog={workspace.catalog} value={selection ?? "none"} others={selection ? [] : [{ value: "none", label: "Choose…" }]} onChange={(value) => setSelection(typeof value === "string" ? null : value)} />
          ) : (
            <div className="field">
              <span>Agent</span>
              <span className="fixed">
                {describeAgent(workspace.catalog, selection)}
                <button type="button" className="quiet" aria-label="Change agent" onClick={() => setIsAgentOpen(true)}>
                  Change
                </button>
              </span>
            </div>
          )}
          {setup !== "" || isSetupOpen || typedSetup !== undefined ? (
            <div>
              <div className="field">
                <label htmlFor="launch-setup">Setup command</label>
                <input id="launch-setup" autoFocus={isSetupOpen} autoComplete="off" spellCheck={false} maxLength={maxSetupLength} placeholder="pnpm install" value={setup} onChange={({ target }) => setTypedSetup(target.value)} />
              </div>
              <p className="launch-hint">Runs once in the new checkout before the agent starts, with the same rights as in your terminal. Leave it empty for none.</p>
            </div>
          ) : (
            <button type="button" className="quiet add-setup" disabled={!base} onClick={() => setIsSetupOpen(true)}>
              <Icon name="plus" /> Setup command <small>optional</small>
            </button>
          )}
        </div>
        <footer>
          <span role="alert">{missing()}</span>
          <button type="button" className="quiet" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={!canStart}>
            {isStarting ? "Starting…" : "Start"}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}

function describeEdits(count: number | null, name: string) {
  const start = `Works on a branch and in a folder of its own. `;
  if (count === null) return `${start}What is not committed in ${name} stays out.`;
  if (count === 0) return `${start}Your checkout of ${name} stays as it is.`;
  return `${start}${count === 1 ? "One file" : `${count} files`} in ${name} ${count === 1 ? "has" : "have"} changes that are not committed. They stay there, and the agent does not get them.`;
}

const nameOf = ({ id, name, path }: ProjectRepository, all: ProjectRepository[]) => (all.some((other) => other.id !== id && other.name === name) ? path.split("/").slice(-2).join("/") : name);

/** Undefined until the answer for this repository is there. */
function useBase(repositoryId: string | undefined) {
  const [answer, setAnswer] = useState<{ repositoryId: string; look: Look }>();
  useEffect(() => {
    if (repositoryId === undefined) return;
    let isCurrent = true;
    const look = async () => {
      const found = await window.octave.implementations.look(repositoryId).catch((): Look => ({ status: "rejected", reason: "failed" }));
      if (isCurrent) setAnswer({ repositoryId, look: found });
    };
    void look();
    // Someone who goes to commit first comes back to the new commit.
    const again = () => void look();
    window.addEventListener("focus", again);
    return () => {
      isCurrent = false;
      window.removeEventListener("focus", again);
    };
  }, [repositoryId]);
  return answer?.repositoryId === repositoryId ? answer?.look : undefined;
}

/** A project without a repository can still get one here, so nobody has to start again from the settings. */
function AddRepository({ projectId }: { projectId: string }) {
  const [problem, setProblem] = useState("");
  const isChoosing = useRef(false);
  const add = async () => {
    if (isChoosing.current) return;
    isChoosing.current = true;
    const found = await window.octave.review.chooseRepository().catch(() => ({ status: "rejected", reason: "failed" }) as const);
    if (found.status === "rejected") setProblem(repositoryProblems[found.reason]);
    if (found.status === "found") {
      const saved = await window.octave.review.saveRepositories(projectId, [found.path]).catch(() => undefined);
      setProblem(saved?.status === "accepted" ? "" : "The repository was not saved. Try again.");
    }
    isChoosing.current = false;
  };
  return (
    <div>
      <div className="field">
        <span>Repository</span>
        <button type="button" className="outline" onClick={() => void add()}>
          <Icon name="plus" /> Choose repository…
        </button>
      </div>
      <p className="launch-hint" role={problem ? "alert" : undefined}>
        {problem || "The project has none yet. The one you choose is added to it."}
      </p>
    </div>
  );
}
