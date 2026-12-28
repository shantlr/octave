import type { WorkspaceData } from "../workspace-state.ts";
import type { IdeaSuggestion, Project } from "@octave/contracts";
import { useState } from "react";
import { Dialog } from "../controls.tsx";
import { Sources } from "./links.tsx";
import type { IdeasControl } from "./use-ideas.ts";

interface SuggestionsProps {
  project: Project;
  workspace: WorkspaceData;
  control: IdeasControl;
  coreStopped: boolean;
  onIdeas: () => void;
  onClose: () => void;
}

/** What messages of this project put off. Nothing is saved until someone chooses it. */
export function Suggestions({ project, workspace, control, coreStopped, onIdeas, onClose }: SuggestionsProps) {
  const [status, setStatus] = useState("");
  const all = workspace.ideas.suggestions.filter(({ projectId, status }) => projectId === project.id && status !== "saved");
  /** Dismissed before this list opened. One that is dismissed now keeps its place, with an undo. */
  const [earlier] = useState(() => new Set(all.filter((suggestion) => suggestion.status === "dismissed").map(({ id }) => id)));
  const rows = all.filter(({ id, status }) => status === "pending" || !earlier.has(id));
  const dismissed = all.filter(({ id, status }) => status === "dismissed" && earlier.has(id));
  const chosen = all.filter(({ id, status }) => status === "pending" && control.chosen.has(id));

  const attempt = async (work: Promise<{ status: string }>, done = "") => {
    const result = await work.catch(() => undefined);
    setStatus(result?.status === "accepted" ? done : "That was not saved. Try again.");
    return result?.status === "accepted";
  };
  const dismiss = async (id: string) => {
    if (await attempt(window.octave.ideas.dismissSuggestion(id))) control.unchoose([id]);
  };
  const restore = (id: string) => void attempt(window.octave.ideas.restoreSuggestion(id));
  const save = async () => {
    const items = chosen.map(({ id }) => ({ suggestionId: id, ideaId: `idea-${crypto.randomUUID()}` }));
    if (await attempt(window.octave.ideas.saveSuggestions(project.id, items), `${items.length} ${items.length === 1 ? "idea" : "ideas"} saved.`)) control.unchoose(items.map(({ suggestionId }) => suggestionId));
  };

  return (
    <Dialog label="Suggestions" className="suggestions" onClose={onClose}>
      <h2>Suggestions for {project.name}</h2>
      <p className="lead">Messages in this project put these off for later. Choose what to keep. Each one becomes its own note.</p>
      <div className="suggestion-list">
        {rows.length === 0 && <p className="none">Nothing to review. Phrases such as “maybe later” or “at some point we could” bring something here.</p>}
        <ul aria-label="To review">
          {rows.map((suggestion) => (
            <Row
              key={suggestion.id}
              suggestion={suggestion}
              isChosen={control.chosen.has(suggestion.id)}
              disabled={coreStopped}
              workspace={workspace}
              onChoose={() => control.choose(suggestion.id)}
              onDismiss={() => void dismiss(suggestion.id)}
              onRestore={() => restore(suggestion.id)}
              onGoTo={(source) => {
                onClose();
                void control.goTo(source);
              }}
            />
          ))}
        </ul>
        {dismissed.length > 0 && (
          <details>
            <summary>Dismissed earlier · {dismissed.length}</summary>
            <ul aria-label="Dismissed earlier">
              {dismissed.map(({ id, text }) => (
                <Dismissed key={id} text={text} disabled={coreStopped} onRestore={() => restore(id)} />
              ))}
            </ul>
          </details>
        )}
      </div>
      <footer>
        <span role="status">{status || `${chosen.length} selected`}</span>
        <button type="button" className="quiet" onClick={onIdeas}>
          Open Ideas
        </button>
        <button type="button" className="primary" disabled={coreStopped || chosen.length === 0} onClick={() => void save()}>
          {chosen.length < 2 ? "Save idea" : `Save ${chosen.length} ideas`}
        </button>
      </footer>
    </Dialog>
  );
}

interface RowProps {
  suggestion: IdeaSuggestion;
  isChosen: boolean;
  disabled: boolean;
  workspace: WorkspaceData;
  onChoose: () => void;
  onDismiss: () => void;
  onRestore: () => void;
  onGoTo: Parameters<typeof Sources>[0]["onGoTo"];
}

function Row({ suggestion, isChosen, disabled, workspace, onChoose, onDismiss, onRestore, onGoTo }: RowProps) {
  const { text, sources, status } = suggestion;
  if (status === "dismissed") return <Dismissed text={text} disabled={disabled} onRestore={onRestore} />;
  return (
    <li className="suggestion" aria-label={text}>
      <label>
        <input type="checkbox" checked={isChosen} disabled={disabled} onChange={onChoose} />
        <span>{text}</span>
      </label>
      <button type="button" className="quiet" aria-label={`Dismiss ${text}`} disabled={disabled} onClick={onDismiss}>
        Dismiss
      </button>
      <details>
        <summary>
          Where this was said · {sources.length} {sources.length === 1 ? "passage" : "passages"}
        </summary>
        <Sources sources={sources} discussions={workspace.discussions} disabled={disabled} onGoTo={onGoTo} />
      </details>
    </li>
  );
}

function Dismissed({ text, disabled, onRestore }: { text: string; disabled: boolean; onRestore: () => void }) {
  return (
    <li className="suggestion dismissed">
      <span>{text}</span>
      <button type="button" className="quiet" aria-label={`Undo dismissing ${text}`} disabled={disabled} onClick={onRestore}>
        Undo
      </button>
    </li>
  );
}
