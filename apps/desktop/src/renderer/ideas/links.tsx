import type { Discussion, IdeaSource } from "@octave/contracts";
import { Icon } from "../controls.tsx";

/** Says when a click brings a closed discussion back, so that never happens by surprise. */
export function DiscussionLink({ discussion, disabled, onOpen }: { discussion: Discussion | undefined; disabled: boolean; onOpen: () => void }) {
  if (!discussion) return null;
  const isClosed = discussion.closedAt !== null;
  return (
    <button type="button" className="discussion-link" title={discussion.title} disabled={disabled && isClosed} onClick={onOpen}>
      <Icon name="discussion" small />
      <span>{discussion.title}</span>
      {isClosed && <small>Reopen</small>}
    </button>
  );
}

interface SourcesProps {
  summaryBenefit?: string | undefined;
  sources: IdeaSource[];
  discussions: Discussion[];
  disabled: boolean;
  onGoTo: (source: IdeaSource) => void;
}

export function passages(sources: IdeaSource[]) {
  return Map.groupBy(sources, s => JSON.stringify([s.discussionId, s.entryId, s.quote]));
}

/** The original words, and the way back to them. */
export function Sources({ summaryBenefit, sources, discussions, disabled, onGoTo }: SourcesProps) {
  return (
    <ul className="sources">
      {Array.from(passages(sources).values(), (group, index) => {
        const source = group[0]!;
        const credits = group.flatMap(s => s.raisedBy ? [s.raisedBy + " · " + s.via] : []);
        const benefits = new Set(group.flatMap(s => s.benefit && s.benefit !== summaryBenefit ? [s.benefit] : []));
        return (
        <li key={index}>
          {credits.map(label => <small key={label}>{label}</small>)}
          {Array.from(benefits, benefit => <div key={benefit}>{benefit}</div>)}
          {source.quote && <blockquote>{source.quote}</blockquote>}
          <DiscussionLink discussion={discussions.find(({ id }) => id === source.discussionId)} disabled={disabled} onOpen={() => onGoTo(source)} />
        </li>
        );
      })}
    </ul>
  );
}
