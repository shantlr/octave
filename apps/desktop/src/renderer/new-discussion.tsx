import type { WorkspaceData } from "./workspace-state.ts";
import { findSelectionProblem, maxGoalLength, maxMessageLength, resolveAgent, type AgentDefault, type AgentSelection } from "@octave/contracts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAttachments } from "./attachments.tsx";
import { useDraft, useWorkspaceStore } from "./workspace.ts";
import { Dialog } from "./controls.tsx";
import { DiscussionModel } from "./discussion-model.tsx";
import { DiscussionProjects, modifier } from "./discussion-projects.tsx";
import { LaunchRepositoryFields, useLaunchRepository } from "./implementation/launch-repository.tsx";
import { explainLaunch } from "./implementation/words.ts";
import { Select } from "./select.tsx";
import { ariaKeys, newDiscussion, send } from "./shortcuts.ts";
import "./new-discussion.css";

const switchMode = { key: "i", mod: true };

interface Props {
  workspace: WorkspaceData;
  initialProjectId: string;
  problem: string;
  coreStopped: boolean;
  onStart: (projectId: string, prompt: string, agent: AgentDefault, explicit: boolean) => Promise<boolean>;
  onLaunched: (discussionId: string) => void;
  onClose: () => void;
}

export function NewDiscussionDialog({ workspace, initialProjectId, problem, coreStopped, onStart, onLaunched, onClose }: Props) {
  const [projectId, setProjectId] = useState(initialProjectId);
  const [choice, setChoice] = useState<AgentSelection>();
  const [implementation, setImplementation] = useState(false);
  const [review, setReview] = useState(false);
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
  const submit = useRef<HTMLButtonElement>(null);
  const { projects, defaultAgent, catalog } = workspace;
  const project = projects.find(({ id }) => id === projectId);
  const preferred = project ? resolveAgent(defaultAgent, project, { agent: null }) : null;
  const selection = choice ?? preferred;
  const agent = selection && !findSelectionProblem(catalog, selection) ? selection : null;
  const goal = prompt.trim();
  const attachments = useAttachments(input, place, prompt, maxMessageLength, draft.edit, saving || coreStopped || review, true);
  const repo = useLaunchRepository(workspace, review ? [projectId] : []);
  const compactReview = repo.repositories.length === 1 && repo.base && repo.branch && repo.target === repo.branch;
  const tooLong = implementation && goal.length > maxGoalLength;
  const disabled = saving || attachments.saving || coreStopped || !project || (implementation && (!goal || tooLong || (review && (!repo.launch || !agent))));
  const action = implementation ? review ? "Start implementation" : "Review setup"
    : !goal ? "Create discussion" : agent ? "Create and send" : "Create with draft";

  useEffect(() => { void window.octave.refreshCatalog().catch(() => {}); }, []);
  useLayoutEffect(() => {
    if (review) input.current?.form?.querySelector<HTMLElement>(".launch-fields button:enabled, .branch-row .select")?.focus();
    else input.current?.focus();
  }, [review, implementation, projectId, compactReview]);

  function edit(build: boolean) {
    setImplementation(build);
    setReview(false);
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
    if (implementation && !review) return setReview(true);
    setSubmitted(prompt);
    let isDone = false;
    try {
      if (!implementation) return void (isDone = await onStart(projectId, goal ? prompt : "", agent, choice !== undefined));
      if (!agent || !repo.launch) return;
      const result = await window.octave.implementations.launch({
        launchId, source: { type: "goal", goal, discussionId: null }, ...repo.launch,
        selection: agent, setupCommand: repo.base?.setupCommand ?? null,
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
      isChanged={!!prompt || choice !== undefined || projectId !== initialProjectId} pickers={!saving}
      shortcuts={[
        { ...newDiscussion, editing: true, disabled: saving, run: onClose },
        { ...send, editing: true, disabled: saving, run: () => submit.current?.click() },
        { ...switchMode, editing: true, disabled: saving, run: () => edit(!implementation) },
        { key: "ArrowUp", mod: true, editing: true, disabled: saving, repeat: true, run: () => cycle(-1) },
        { key: "ArrowDown", mod: true, editing: true, disabled: saving, repeat: true, run: () => cycle(1) },
        ...projects.slice(0, 9).map(({ id }, index) => ({ key: String(index + 1), mod: true, editing: true, disabled: saving, run: () => pick(id) })),
        ...(review ? [{ key: "Escape", editing: true, disabled: saving, run: () => edit(true) }] : []),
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
            <textarea key={draft.id} id="discussion-prompt" ref={input} autoFocus hidden={review} maxLength={attachments.maxLength}
              aria-label={implementation ? "Implementation goal" : "First message"}
              placeholder={implementation ? "What should change?" : "What would you like to discuss?"}
              value={attachments.body} onChange={(event) => attachments.edit(event.target.value)} />
            {review && (
              <div className="launch">
                {attachments.body.trim() && <p className="goal">{attachments.body.trim()}</p>}
                <div className="branch-row">
                  {compactReview && (
                    <>
                      <strong title={repo.repository?.path}>{repo.repository?.name}</strong> from
                      <Select
                        label="Starting branch"
                        compact={{}}
                        value={repo.branch?.ref ?? ""}
                        options={repo.base?.branches.map(({ ref, name }) => ({ value: ref, label: name })) ?? []}
                        onChange={(start) => repo.choose({ start })}
                      />
                    </>
                  )}
                  <button type="button" className="quiet" onClick={() => edit(true)}>Edit goal</button>
                </div>
                {compactReview ? (
                  <p>The agent will work in a separate worktree. You can review changes before merging.</p>
                ) : (
                  <div className="launch-fields"><LaunchRepositoryFields choice={repo} projectId={projectId} /></div>
                )}
                {repo.base?.setupCommand && <p>Setup command · {repo.base.setupCommand}</p>}
                {project?.autoPermissions && <p>Automatic permissions are enabled for this project.</p>}
              </div>
            )}
            <div role="alert">{tooLong ? attachments.hasFiles ? "Shorten the goal or remove an attachment." : `Shorten the goal to ${maxGoalLength} characters.` : (implementation ? launchError || (review && !agent && "Choose a model to start.") : problem) || draft.problem}</div>
          </section>
          <div className="attachments">
            {attachments.list}
            {!review && attachments.error}
          </div>
          <footer>
            {!review && attachments.controls}
            <DiscussionModel catalog={catalog} pins={workspace.pinnedModels} preferred={preferred} choice={choice} onChange={(value) => {
              setChoice(value);
              if (!review) input.current?.focus();
            }} />
            <button ref={submit} className="primary" disabled={disabled} aria-keyshortcuts={ariaKeys(send)}>
              {action}<kbd aria-hidden>{modifier}↵</kbd>
            </button>
          </footer>
        </div>
      </form>
    </Dialog>
  );
}
