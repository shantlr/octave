import { Checkbox } from "../controls.tsx";
import { Button } from "../ui/button.tsx";
import { SubmitButton } from "../ui/submit-button.tsx";
import type { WorkspaceData } from "../workspace-state.ts";
import { matchesSearch, type IdeaSuggestion, type Project } from "@octave/contracts";
import { useState } from "react";
import { passages, Sources } from "./links.tsx";
import type { IdeasControl } from "./use-ideas.ts";

interface SuggestionsProps {
  project: Project;
  workspace: WorkspaceData;
  control: IdeasControl;
  coreStopped: boolean;
  search: string;
}

/** What messages of this project put off. Nothing is saved until someone chooses it. */
export function Suggestions({ project, workspace, control, coreStopped, search }: SuggestionsProps) {
  const [status, setStatus] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const all = workspace.ideas.suggestions.filter(({ projectId, status }) => projectId === project.id && status !== "saved");
  /** Dismissed before this list opened. One that is dismissed now keeps its place, with an undo. */
  const [earlier, setEarlier] = useState(() => new Set(all.filter((suggestion) => suggestion.status === "dismissed").map(({ id }) => id)));
  const found = !search ? all : all.filter(item => matchesSearch(item, search));
  const rows = found.filter(({ id, status }) => status === "pending" || !earlier.has(id));
  const dismissed = found.filter(({ id, status }) => status === "dismissed" && earlier.has(id));
  const chosen = all.filter(({ id, status }) => status === "pending" && control.chosen.has(id));

  const attempt = async (work: Promise<{ status: string }>, done = "") => {
    const result = await work.catch(() => undefined);
    setStatus(result?.status === "accepted" ? done : "That was not saved. Try again.");
    return result?.status === "accepted";
  };
  const dismiss = async (id: string) => {
    if (await attempt(window.octave.ideas.dismissSuggestion(id))) control.unchoose([id]);
  };
  const restore = async (id: string) => {
    if (await attempt(window.octave.ideas.restoreSuggestion(id))) {
      setEarlier(previous => {
        const next = new Set(previous);
        next.delete(id);
        return next;
      });
    }
  };
  const save = async () => {
    if (isSaving) return;
    setIsSaving(true);
    const items = chosen.map(({ id }) => ({ suggestionId: id, ideaId: `idea-${crypto.randomUUID()}` }));
    if (await attempt(window.octave.ideas.saveSuggestions(project.id, items), `${items.length} ${items.length === 1 ? "idea" : "ideas"} saved to Inbox.`)) control.unchoose(items.map(({ suggestionId }) => suggestionId));
    setIsSaving(false);
  };

  return (
    <section className="suggestions" aria-label="Suggestions">
      <div className="suggestion-list">
        <p>Choose suggestions to save as separate ideas in your Inbox.</p>
        <ul aria-label="To review">
          {rows.map((suggestion) => (
            <Row
              key={suggestion.id}
              suggestion={suggestion}
              isChosen={control.chosen.has(suggestion.id)}
              disabled={coreStopped}
              workspace={workspace}
              onChoose={() => {
                setStatus("");
                control.choose(suggestion.id);
              }}
              onDismiss={() => dismiss(suggestion.id)}
              onRestore={() => restore(suggestion.id)}
              onGoTo={(source) => void control.goTo(source)}
            />
          ))}
        </ul>
        {!rows.some(item => item.status === "pending") && <p>{search.trim() ? "No matching suggestions." : "Nothing to review."}</p>}
        {dismissed.length > 0 && (
          <details data-fold="earlier">
            <summary>Dismissed earlier · {dismissed.length}</summary>
            <ul aria-label="Dismissed earlier">
              {dismissed.map(({ id, text }) => (
                <Dismissed key={id} row={`earlier-${id}`} text={text} disabled={coreStopped} onRestore={() => restore(id)} />
              ))}
            </ul>
          </details>
        )}
      </div>
      <footer>
        <span role="status">{status || `${chosen.length} selected`}</span>
        <SubmitButton type="button" anywhere disabled={coreStopped || isSaving || chosen.length === 0} onClick={save}>
          {chosen.length < 2 ? "Save idea" : `Save ${chosen.length} ideas`}
        </SubmitButton>
      </footer>
    </section>
  );
}

interface RowProps {
  suggestion: IdeaSuggestion;
  isChosen: boolean;
  disabled: boolean;
  workspace: WorkspaceData;
  onChoose: () => void;
  onDismiss: () => Promise<void>;
  onRestore: () => Promise<void>;
  onGoTo: Parameters<typeof Sources>[0]["onGoTo"];
}

function Row({ suggestion, isChosen, disabled, workspace, onChoose, onDismiss, onRestore, onGoTo }: RowProps) {
  const { id, text, sources, status } = suggestion;
  const count = passages(sources).size;
  const authors = [...new Set(sources.map(s => s.raisedBy).filter(Boolean))].join(" and ");
  const benefit = sources.find(s => s.benefit)?.benefit;
  if (status === "dismissed") return <Dismissed row={id} text={text} disabled={disabled} onRestore={onRestore} />;
  return (
    <li className="suggestion" data-row={id} aria-label={text}>
      <label>
        <Checkbox checked={isChosen} disabled={disabled} onChange={onChoose} />
        <span>{text}{benefit && <span className="idea-benefit">{benefit}</span>}</span>
      </label>
      <Button type="button" className="quiet" aria-label={`Dismiss ${text}`} disabled={disabled} onClick={onDismiss}>
        Dismiss
      </Button>
      <details data-fold={id}>
        <summary>
          {authors && <strong>{authors} · </strong>}
          <span>Where this was said · {count} {count === 1 ? "passage" : "passages"}</span>
        </summary>
        <Sources summaryBenefit={benefit} sources={sources} discussions={workspace.discussions} disabled={disabled} onGoTo={onGoTo} />
      </details>
    </li>
  );
}

function Dismissed({ row, text, disabled, onRestore }: { row: string; text: string; disabled: boolean; onRestore: () => Promise<void> }) {
  return (
    <li className="suggestion dismissed" data-row={row}>
      <span>{text}</span>
      <Button type="button" className="quiet" aria-label={`Undo dismissing ${text}`} disabled={disabled} onClick={onRestore}>
        Undo
      </Button>
    </li>
  );
}
