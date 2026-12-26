import { maxTitleLength, type Project } from "@octave/contracts";
import { useState } from "react";
import { Dialog } from "./controls.tsx";
import { Select } from "./select.tsx";

interface Props {
  projects: Project[];
  initialProjectId: string;
  problem: string;
  coreStopped: boolean;
  onStart: (projectId: string, title?: string) => Promise<void>;
  onClose: () => void;
}

export function NewDiscussionDialog({ projects, initialProjectId, problem, coreStopped, onStart, onClose }: Props) {
  const [projectId, setProjectId] = useState(initialProjectId);
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);
  return (
    <Dialog label="New discussion" className="editor" isChanged={!!title || projectId !== initialProjectId} onClose={() => !saving && onClose()}>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (saving || coreStopped) return;
          setSaving(true);
          await onStart(projectId, title.trim() || undefined);
          setSaving(false);
        }}
      >
        <h2>New discussion</h2>
        <label className="field-label" htmlFor="discussion-title">
          Title <small>Optional</small>
        </label>
        <input id="discussion-title" autoFocus maxLength={maxTitleLength} placeholder="Use the first message as the title" disabled={saving} value={title} onChange={(event) => setTitle(event.target.value)} />
        <span className="field-label">Project</span>
        <Select label="Project" options={projects.map(({ id, name }) => ({ value: id, label: name }))} value={projectId} disabled={saving} onChange={setProjectId} />
        <footer>
          <span role="alert">{problem}</span>
          <button type="button" className="quiet" disabled={saving} onClick={onClose}>Cancel</button>
          <button className="primary" disabled={saving || coreStopped}>Create discussion</button>
        </footer>
      </form>
    </Dialog>
  );
}
