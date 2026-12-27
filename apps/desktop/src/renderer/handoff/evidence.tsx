import type { BriefReference, DraftInput, DraftSource } from "@octave/contracts";
import { describeSource } from "./words.ts";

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
