import type { WorkspaceData } from "./workspace-state.ts";
import { findSelectionProblem, maxGoalLength, maxMessageLength, resolveAgent, type AgentDefault, type AgentSelection } from "@octave/contracts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { explainNoAgents } from "./agent-choice.tsx";
import { useAttachments } from "./attachments.tsx";
import { useDraft, useWorkspaceStore } from "./workspace.ts";
import { Dialog } from "./controls.tsx";
import { useLaunchRunner } from "./runner-choice.tsx";
import { ModelChoice } from "./model-choice.tsx";
import { DiscussionProjects, modifier } from "./discussion-projects.tsx";
import { InlineSetup, StartingBranch, explainRepository } from "./implementation/inline-setup.tsx";
import { useLaunchRepository } from "./implementation/launch-repository.tsx";
import { explainLaunch } from "./implementation/words.ts";
import { ariaKeys, newDiscussion } from "./shortcuts.ts";
import { SubmitButton } from "./ui/submit-button.tsx";
import "./new-discussion.css";

const switchMode = { key: "i", mod: true };

interface Props {
  workspace: WorkspaceData;
  initialProjectId: string;
  problem: string;
  coreStopped: boolean;
  onStart: (projectId: string, prompt: string, agent: AgentDefault, explicit: boolean, runner: string) => Promise<boolean>;
  onLaunched: (discussionId: string) => void;
  onClose: () => void;
}

export function NewDiscussionDialog({ workspace, initialProjectId, problem, coreStopped, onStart, onLaunched, onClose }: Props) {
  const [projectId, setProjectId] = useState(initialProjectId);
  const [choice, setChoice] = useState<AgentSelection>();
  const [implementation, setImplementation] = useState(false);
  const [launchId] = useState(() => "launch-" + crypto.randomUUID());
  const [launchError, setLaunchError] = useState("");
  /** What is on its way. It stays on screen while the dialog fades out, after the draft was cleared. */
  const [submitted, setSubmitted] = useState<string>();
  const saving = submitted !== undefined;
  const place = { type: implementation ? "implementation" as const : "discussion" as const, projectId };
  const draft = useDraft(place);
  const clearSubmitted = useWorkspaceStore((state) => state.clearSubmitted);
  const prompt = submitted ?? draft.text;
  const input = useRef<HTMLTextAreaElement>(null);
  const { projects, catalog } = workspace;
  const project = projects.find(({ id }) => id === projectId);
  const preferred = project ? resolveAgent(workspace, project, { agent: null }) : null;
  const selection = choice ?? preferred;
  const agent = selection && !findSelectionProblem(catalog, selection) ? selection : null;
  // An agent that is still being asked can turn out to be fine.
  const availability = catalog.backends.find(({ id }) => id === selection?.backendId)?.availability.status;
  const needsModel = !agent && availability !== "unchecked" && availability !== "checking";
  const noAgents = needsModel ? explainNoAgents(catalog) : undefined;
  const goal = prompt.trim();
  const attachments = useAttachments(input, place, prompt, maxMessageLength, draft.edit, saving || coreStopped, true);
  const repo = useLaunchRepository(workspace, implementation ? [projectId] : []);
  const tooLong = implementation && goal.length > maxGoalLength;
  const runner = useLaunchRunner(workspace, projectId, place.type, saving || coreStopped, true);
  const disabled = !!runner.problem || saving || attachments.saving || coreStopped || !project || (implementation && (!goal || tooLong || !repo.launch || !agent));
  const action = implementation ? "Start implementation"
    : !goal ? "Create discussion" : agent ? "Create and send" : "Create with draft";

  useEffect(() => { void window.octave.refreshCatalog().catch(() => {}); }, []);
  useLayoutEffect(() => input.current?.focus(), [implementation, projectId]);

  function edit(build: boolean) {
    setImplementation(build);
    setLaunchError("");
    input.current?.focus();
  }

  function pick(id: string) {
    if (id !== projectId) {
      setChoice(undefined);
      setProjectId(id);
      edit(implementation);
    } else input.current?.focus();
  }

  async function start() {
    if (disabled) return;
    setLaunchError("");
    setSubmitted(prompt);
    let isDone = false;
    try {
      if (!implementation) return void (isDone = await onStart(projectId, goal ? prompt : "", agent, choice !== undefined, runner.runner));
      if (!agent || !repo.launch) return;
      const result = await window.octave.implementations.launch({
        launchId, source: { type: "goal", goal, discussionId: null }, ...repo.launch,
        selection: agent, runner: runner.runner, setupCommand: repo.base?.setupCommand ?? null,
      }, { place, text: prompt }).catch(() => undefined);
      isDone = result?.status === "accepted";
      if (result?.status === "accepted") {
        clearSubmitted(place, prompt);
        onLaunched(result.discussionId);
      } else setLaunchError(explainLaunch(result));
    } finally {
      if (!isDone) setSubmitted(undefined);
    }
  }

  const cycle = (step: number) => {
    const index = projects.findIndex(({ id }) => id === projectId);
    const target = projects[(index + step + projects.length) % projects.length];
    if (target) pick(target.id);
  };

  return (
    <Dialog label={implementation ? "New implementation" : "New discussion"} className="discussion-start"
      isChanged={!!prompt || choice !== undefined || projectId !== initialProjectId || repo.isChanged} pickers={!saving}
      shortcuts={[
        { ...newDiscussion, editing: true, disabled: saving, run: onClose },
        { ...switchMode, editing: true, disabled: saving, run: () => edit(!implementation) },
        { key: "ArrowUp", mod: true, editing: true, disabled: saving, repeat: true, run: () => cycle(-1) },
        { key: "ArrowDown", mod: true, editing: true, disabled: saving, repeat: true, run: () => cycle(1) },
        ...projects.slice(0, 9).map(({ id }, index) => ({ key: String(index + 1), mod: true, editing: true, disabled: saving, run: () => pick(id) })),
      ]}
      onClose={() => !saving && onClose()}>
      <form inert={saving} {...attachments.events} onSubmit={(event) => { event.preventDefault(); void start(); }}>
        <DiscussionProjects projects={projects} selected={projectId} onPick={pick} />
        <div className="writing">
          <section>
            <div className="mode-row">
              <div role="group" aria-label="Mode">
                <button type="button" aria-pressed={!implementation} onClick={() => edit(false)}>
                  <svg viewBox="0 0 24 24" aria-hidden><path d="M5 4h14q2 0 2 2v10q0 2-2 2H9l-6 4V6q0-2 2-2Z" /></svg>
                  Discussion
                </button>
                <button type="button" aria-pressed={implementation} onClick={() => edit(true)}>
                  <svg viewBox="0 0 24 24" aria-hidden><path d="m7 6-6 6 6 6m10-12 6 6-6 6M14 3l-4 18" /></svg>
                  Implementation
                </button>
              </div>
              <button type="button" aria-label="Switch mode" aria-keyshortcuts={ariaKeys(switchMode)} onClick={() => edit(!implementation)}><kbd>{modifier}I</kbd></button>
            </div>
            <textarea key={draft.id} id="discussion-prompt" ref={input} autoFocus maxLength={attachments.maxLength}
              aria-label={implementation ? "Implementation goal" : "First message"}
              placeholder={implementation ? "What should change?" : "What would you like to discuss?"}
              value={attachments.body} onChange={(event) => attachments.edit(event.target.value)} />
            {implementation && project && <InlineSetup key={projectId} project={project} choice={repo} onChosen={() => input.current?.focus()} />}
            <div role="alert">{runner.problem || (tooLong ? attachments.hasFiles ? "Shorten the goal or remove an attachment." : `Shorten the goal to ${maxGoalLength} characters.` : (implementation ? launchError || draft.problem || explainRepository(repo) || (needsModel && (noAgents ?? "Choose a model to start.")) : problem || draft.problem || noAgents))}</div>
            {!runner.problem && runner.runner !== "local" &&
              <div className="runner-note">{implementation ?
                "The runner receives the selected commit and its history. Setup, edits and tests run there." :
                "The runner receives committed history for reading. Brief and Studio edits sync with this Mac."}</div>}
          </section>
          <div className="attachments">
            {attachments.list}
            {attachments.error}
          </div>
          <footer>
            {attachments.controls}
            <ModelChoice label="Model" shortcuts catalog={catalog} pins={workspace.pinnedModels} projectDefault={preferred} value={choice ?? null} onChange={(value) => {
              setChoice(value ?? undefined);
              input.current?.focus();
            }} />
            {runner.picker}
            {implementation && repo.repositories.length === 1 && <StartingBranch choice={repo} onChosen={() => input.current?.focus()} />}
            <SubmitButton disabled={disabled}>{action}</SubmitButton>
          </footer>
        </div>
      </form>
    </Dialog>
  );
}
