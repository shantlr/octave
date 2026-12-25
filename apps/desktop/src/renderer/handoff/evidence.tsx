import type { BriefEvidence, BriefReference, DraftInput, DraftSource, WorkspaceSnapshot } from "@octave/contracts";
import { describeSource, sectionNames } from "./words.ts";

/** Goes to a message, and closes the handoff for it. */
export type ShowMessage = (entryId: string) => void;

export function SourceText({ kind, id, role, text, omittedCharacters = 0, onShow }: Pick<DraftSource, "kind" | "id"> & { role?: DraftSource["role"] | undefined; text: string | undefined; omittedCharacters?: number; onShow: ShowMessage }) {
  return (
    <li className="brief-source" data-source={kind}>
      <div className="brief-source-head">
        <span>{describeSource(kind, role)}</span>
        {omittedCharacters > 0 && <small>Beginning cut</small>}
        {kind === "message" && (
          <button type="button" className="quiet" onClick={() => onShow(id)}>
            Show in discussion
          </button>
        )}
      </div>
      <blockquote>{text ?? (kind === "message" ? "Further back in the discussion." : "No longer there.")}</blockquote>
    </li>
  );
}

/** The records behind a suggestion, as the agent got them. */
export function SuggestionSources({ references, input, onShow }: { references: BriefReference[]; input: DraftInput; onShow: ShowMessage }) {
  const sources = references.flatMap(({ kind, id }) => input.sources.filter((source) => source.kind === kind && source.id === id));
  return (
    <details className="brief-evidence">
      <summary>{sources.length === 1 ? "1 source" : `${sources.length} sources`}</summary>
      <ul>
        {sources.map((source) => (
          <SourceText key={source.label} {...source} onShow={onShow} />
        ))}
      </ul>
    </details>
  );
}

/** Lines of a brief with the records behind them, as those are now. */
export function EvidenceList({ evidence, workspace, onShow }: { evidence: BriefEvidence[]; workspace: WorkspaceSnapshot; onShow: ShowMessage }) {
  const find = ({ kind, id }: BriefReference) => {
    if (kind === "message") {
      const entry = workspace.entries.find((candidate) => candidate.id === id);
      return { role: entry?.role, text: entry?.text };
    }
    const text = kind === "decision" ? workspace.decisions.find((candidate) => candidate.id === id)?.text : workspace.ideas.notes.find((candidate) => candidate.id === id)?.text;
    return { text };
  };
  return (
    <ul className="brief-evidence-list">
      {evidence.map(({ section, text, references }) => (
        <li key={`${section} ${text}`}>
          <small>{sectionNames[section]}</small>
          <p>{text}</p>
          <details className="brief-evidence">
            <summary>{references.length === 1 ? "1 source" : `${references.length} sources`}</summary>
            <ul>
              {references.map((reference) => (
                <SourceText key={`${reference.kind} ${reference.id}`} {...reference} {...find(reference)} onShow={onShow} />
              ))}
            </ul>
          </details>
        </li>
      ))}
    </ul>
  );
}
