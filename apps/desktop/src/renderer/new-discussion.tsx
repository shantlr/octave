import { findSelectionProblem, maxMessageLength, maxTitleLength, resolveAgent, type AgentDefault, type WorkspaceSnapshot } from "@octave/contracts";
import { useEffect, useState } from "react";
import { describeAgent } from "./agent-choice.tsx";
import { isSendShortcut } from "./shortcuts.ts";
import { Dialog } from "./controls.tsx";
import { Select } from "./select.tsx";

interface Props {
  workspace: WorkspaceSnapshot;
  initialProjectId: string;
  problem: string;
  coreStopped: boolean;
  onStart: (projectId: string, prompt: string, agent: AgentDefault, title?: string) => Promise<void>;
  onClose: () => void;
}

export function NewDiscussionDialog({ workspace, initialProjectId, problem, coreStopped, onStart, onClose }: Props) {
  const [projectId, setProjectId] = useState(initialProjectId);
  const [prompt, setPrompt] = useState("");
  const { projects, defaultAgent, catalog } = workspace;
  const project = projects.find(({ id }) => id === projectId);
  const selection = project && resolveAgent(defaultAgent, project, { agent: null });
  const selectionProblem = selection ? findSelectionProblem(catalog, selection) : undefined;
  const agent = selection && !selectionProblem ? selection : null;
  const isChecking = catalog.backends.some(({ id, availability }) => id === selection?.backendId && availability.status === "checking");
  const hasPrompt = !!prompt.trim();
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);
  // What is known can be old. Asks once for each agent, and only when it could not be used otherwise.
  const staleBackendId = selectionProblem === "backend-unavailable" ? selection?.backendId : undefined;
  useEffect(() => {
    if (staleBackendId) void window.octave.refreshCatalog().catch(() => {});
  }, [staleBackendId]);
  return (
    <Dialog label="New discussion" className="editor" isChanged={!!prompt || !!title || projectId !== initialProjectId} onClose={() => !saving && onClose()}>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (saving || coreStopped || !project) return;
          setSaving(true);
          try {
            await onStart(projectId, hasPrompt ? prompt : "", agent, title.trim() || undefined);
          } finally {
            setSaving(false);
          }
        }}
      >
        <h2>New discussion</h2>
        <label className="field-label" htmlFor="discussion-prompt">
          Initial prompt <small>Optional</small>
        </label>
        <textarea
          id="discussion-prompt"
          autoFocus
          rows={4}
          maxLength={maxMessageLength}
          placeholder="What would you like to work on?"
          disabled={saving}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={(event) => {
            if (!isSendShortcut(event)) return;
            event.preventDefault();
            if (!event.repeat && hasPrompt) event.currentTarget.form?.requestSubmit();
          }}
        />
        <label className="field-label" htmlFor="discussion-title">
          Title <small>Optional</small>
        </label>
        <input id="discussion-title" maxLength={maxTitleLength} placeholder="Let the agent name this discussion" disabled={saving} value={title} onChange={(event) => setTitle(event.target.value)} />
        <span className="field-label">Project</span>
        <Select label="Project" options={projects.map(({ id, name }) => ({ value: id, label: name }))} value={projectId} disabled={saving} onChange={setProjectId} />
        {hasPrompt && <small>{agent ? `Send to ${describeAgent(catalog, agent)}` : isChecking ? "Checking whether the agent is available…" : "Choose an agent in the discussion to send this draft."}</small>}
        <footer>
          <span role="alert">{problem}</span>
          <button type="button" className="quiet" disabled={saving} onClick={onClose}>Cancel</button>
          <button className="primary" disabled={saving || coreStopped || !project}>{hasPrompt ? agent ? "Create and send" : "Create with draft" : "Create discussion"}</button>
        </footer>
      </form>
    </Dialog>
  );
}
