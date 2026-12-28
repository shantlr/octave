import type { Discussion, IdeaSource } from "@octave/contracts";
import { Icon } from "../controls.tsx";

/** Says when a click brings a closed discussion back, so that never happens by surprise. */
export function DiscussionLink({ discussion, disabled, onOpen }: { discussion: Discussion | undefined; disabled: boolean; onOpen: () => void }) {
  if (!discussion) return null;
  const isClosed = discussion.closedAt !== null;
  return (
    <button type="button" className="discussion-link" title={discussion.title} disabled={disabled && isClosed} onClick={onOpen}>
      <Icon name="comment" />
      <span>{discussion.title}</span>
      {isClosed && <small>Reopen</small>}
    </button>
  );
}

interface SourcesProps {
  sources: IdeaSource[];
  discussions: Discussion[];
  disabled: boolean;
  onGoTo: (source: IdeaSource) => void;
}

/** The original words, and the way back to them. */
export function Sources({ sources, discussions, disabled, onGoTo }: SourcesProps) {
  return (
    <ul className="sources">
      {sources.map((source, index) => (
        <li key={index}>
          {source.quote && <blockquote>{source.quote}</blockquote>}
          <DiscussionLink discussion={discussions.find(({ id }) => id === source.discussionId)} disabled={disabled} onOpen={() => onGoTo(source)} />
        </li>
      ))}
    </ul>
  );
}

/** Stands in the header of the conversation and of the notes. */
export function SuggestionsButton({ count, onOpen }: { count: number; onOpen: () => void }) {
  const label = `${count} ${count === 1 ? "suggestion" : "suggestions"}`;
  return (
    <button type="button" className="outline header-action suggestions-button" aria-label={label} aria-description="Thoughts that messages put off for later" onClick={onOpen}>
      <Icon name="sparkle" /> {count} <span>{count === 1 ? "suggestion" : "suggestions"}</span>
    </button>
  );
}
