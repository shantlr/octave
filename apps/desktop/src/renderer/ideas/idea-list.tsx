import { ideaTitle, splitAttachments, type Idea } from "@octave/contracts";
import type { KeyboardEvent } from "react";
import { Checkbox, Icon } from "../controls.tsx";
import type { RelatedWork } from "./ideas-state.ts";

/** A saved idea, or the new one that has no words in the workspace yet. */
export type ListedIdea = Pick<Idea, "id" | "text" | "sources"> & { createdAt?: string };

interface IdeaListProps {
  items: ListedIdea[];
  openId: string | undefined;
  checked: ReadonlySet<string>;
  related: ReadonlyMap<string, RelatedWork>;
  onOpen: (id: string) => void;
  /** With the arrow keys, which stay in the list. */
  onBrowse: (id: string) => void;
  onCheck: (id: string) => void;
}

export function IdeaList({ items, openId, checked, related, onOpen, onBrowse, onCheck }: IdeaListProps) {
  const move = (event: KeyboardEvent<HTMLElement>) => {
    const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    const row = (event.target as Element).closest(".idea-select")?.closest<HTMLElement>("[data-row]");
    if (!step || !row || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    const next = items[items.findIndex(({ id }) => id === row.dataset["row"]) + step];
    if (!next) return;
    event.currentTarget.querySelector<HTMLElement>(`[data-row="${CSS.escape(next.id)}"] .idea-select`)?.focus({ preventScroll: true });
    onBrowse(next.id);
  };
  return (
    <ul className="idea-rows" data-choosing={checked.size > 0 || undefined} onKeyDown={move}>
      {items.map(({ id, text, createdAt }) => {
        const title = text.trim() ? ideaTitle(text) : createdAt ? "Empty note" : "New idea";
        const { body, files } = splitAttachments(text);
        const rest = body.trim().replace(/^[^\n]*/, "").trim();
        return (
          <li key={id} className="idea-row" data-row={id}>
            <button type="button" className="idea-select" aria-current={id === openId || undefined} onClick={() => onOpen(id)}>
              <span>
                <b>{title}</b>
                <small>{[files.length > 0 && `${files.length} attached`, rest].filter(Boolean).join(" · ")}</small>
                <RelatedCounts work={related.get(id)} isShort />
              </span>
              <IdeaDate createdAt={createdAt} />
            </button>
            {createdAt && <Checkbox label={`Select ${title}`} checked={checked.has(id)} onChange={() => onCheck(id)} />}
          </li>
        );
      })}
    </ul>
  );
}

export function IdeaDate({ createdAt }: { createdAt: string | undefined }) {
  const date = createdAt ? new Date(createdAt) : new Date();
  const isToday = date.toDateString() === new Date().toDateString();
  return (
    <time dateTime={createdAt} title={createdAt && date.toLocaleString()}>
      {isToday ? "Today" : date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}
    </time>
  );
}

/** What came of an idea. Only to be read, so it has nothing to click. */
export function RelatedCounts({ work, isShort = false }: { work: RelatedWork | undefined; isShort?: boolean }) {
  if (!work) return null;
  const discussions = `${work.discussions} ${work.discussions === 1 ? "discussion" : "discussions"}`;
  const merged = `${work.merged} merged ${work.merged === 1 ? "implementation" : "implementations"}`;
  return (
    <span className="idea-counts">
      <span role="img" aria-label={discussions} title={discussions}>
        <Icon name="discussion" small />
        {isShort ? work.discussions : discussions}
      </span>
      {work.merged > 0 && (
        <span role="img" aria-label={merged} title={merged} className="merged">
          <Icon name="branch" small />
          {work.merged} merged
        </span>
      )}
    </span>
  );
}
