import { findSelectionProblem, maxGoalLength, maxMessageLength, resolveAgent, type AgentDefault, type WorkspaceSnapshot } from "@octave/contracts";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useAttachments } from "./attachments.tsx";
import { Dialog } from "./controls.tsx";
import { DiscussionModel } from "./discussion-model.tsx";
import { DiscussionProjects, modifier } from "./discussion-projects.tsx";
import { LaunchRepositoryFields, useLaunchRepository } from "./implementation/launch-repository.tsx";
import { explainLaunch } from "./implementation/words.ts";
import { Select } from "./select.tsx";
import { isMac, isSendShortcut } from "./shortcuts.ts";
import "./new-discussion.css";

interface Props {
  workspace: WorkspaceSnapshot;
  initialProjectId: string;
  problem: string;
  coreStopped: boolean;
  onStart: (projectId: string, prompt: string, agent: AgentDefault, explicit: boolean) => Promise<void>;
  onLaunched: (discussionId: string) => void;
  onClose: () => void;
}

export function NewDiscussionDialog({ workspace, initialProjectId, problem, coreStopped, onStart, onLaunched, onClose }: Props) {
  const [projectId, setProjectId] = useState(initialProjectId);
  const [prompt, setPrompt] = useState("");
  const [choice, setChoice] = useState<AgentDefault>();
  const [implementation, setImplementation] = useState(false);
  const [review, setReview] = useState(false);
  const [launchId] = useState(() => "launch-" + crypto.randomUUID());
  const [launchError, setLaunchError] = useState("");
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const { projects, defaultAgent, catalog } = workspace;
  const project = projects.find(({ id }) => id === projectId);
  const preferred = project ? resolveAgent(defaultAgent, project, { agent: null }) : null;
  const selection = choice === undefined ? preferred : choice;
  const agent = selection && !findSelectionProblem(catalog, selection) ? selection : null;
  const goal = prompt.trim();
  const attachments = useAttachments(input, prompt, maxMessageLength, setPrompt, saving || coreStopped || review, true);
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
    setSaving(true);
    try {
      if (!implementation) return await onStart(projectId, goal ? prompt : "", agent, choice !== undefined);
      if (!agent || !repo.launch) return;
      const result = await window.octave.implementations.launch({
        launchId, source: { type: "goal", goal, discussionId: null }, ...repo.launch,
        selection: agent, setupCommand: repo.base?.setupCommand ?? null,
      }).catch(() => undefined);
      if (result?.status === "accepted") onLaunched(result.discussionId);
      else setLaunchError(explainLaunch(result));
    } finally {
      setSaving(false);
    }
  }

  function shortcut(event: KeyboardEvent<HTMLDialogElement>) {
    if (saving || event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (review && event.key === "Escape" && !event.currentTarget.querySelector(":popover-open")) {
      event.preventDefault();
      edit(true);
      return;
    }
    if (event.altKey || event.metaKey !== isMac || event.ctrlKey === isMac) return;
    const key = event.key.toUpperCase();
    if (event.shiftKey) {
      if (key !== "M" && key !== "L") return;
      const menu = event.currentTarget.querySelector<HTMLButtonElement>(`[data-shortcut="${key}"]`);
      if (!menu) return;
      event.preventDefault();
      if (!event.repeat) {
        menu.focus();
        menu.click();
      }
      return;
    }
    const step = key === "ARROWUP" ? -1 : key === "ARROWDOWN" ? 1 : 0;
    const index = projects.findIndex(({ id }) => id === projectId);
    const next = step ? (index + step + projects.length) % projects.length : Number(key) - 1;
    const target = projects[next];
    if (target) pick(target.id);
    else if (key === "I") {
      if (!event.repeat) edit(!implementation);
    } else if (isSendShortcut(event)) {
      // An open list still shows a choice that is not made.
      if (!event.repeat && !event.currentTarget.querySelector(".options:popover-open")) submit.current?.click();
    } else return;
    event.preventDefault();
  }

  return (
    <Dialog label={implementation ? "New implementation" : "New discussion"} className="discussion-start"
      isChanged={!!prompt || choice !== undefined || projectId !== initialProjectId} onKeyDown={shortcut}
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
              <button type="button" aria-label="Switch mode" aria-keyshortcuts={isMac ? "Meta+I" : "Control+I"} onClick={() => edit(!implementation)}><kbd>{modifier}I</kbd></button>
            </div>
            <textarea id="discussion-prompt" ref={input} autoFocus hidden={review} maxLength={attachments.maxLength}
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
            <div role="alert">{tooLong ? attachments.chips ? "Shorten the goal or remove an attachment." : `Shorten the goal to ${maxGoalLength} characters.` : implementation ? launchError || (review && !agent && "Choose a model to start.") : problem}</div>
          </section>
          {(!review || attachments.chips) && (
            <div className="attachments">
              {!review && attachments.controls}
              {attachments.chips}
            </div>
          )}
          <footer>
            <DiscussionModel catalog={catalog} preferred={preferred} choice={choice} onChange={(value) => {
              setChoice(value);
              if (!review) input.current?.focus();
            }} />
            <button ref={submit} className="primary" disabled={disabled} aria-keyshortcuts={isMac ? "Meta+Enter" : "Control+Enter"}>
              {action}<kbd aria-hidden>{modifier}↵</kbd>
            </button>
          </footer>
        </div>
      </form>
    </Dialog>
  );
}
