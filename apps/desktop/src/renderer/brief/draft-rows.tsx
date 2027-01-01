import { useState } from "react";
import { Icon } from "../controls.tsx";
import { sessionStatus } from "../session-status.ts";
import { useWorkspaceStore } from "../workspace.ts";
import type { ShownBrief } from "./use-brief.ts";

interface Props {
  closed: boolean;
  discussionId: string;
  /** The brief on screen, of any discussion. */
  shown: ShownBrief | undefined;
  onOpen: (brief: ShownBrief) => void;
}

/** The briefs of a discussion that nobody started, below its sessions. They only lead to the Brief pane, where the work can start. */
export function DraftRows({ discussionId, shown, onOpen, closed }: Props) {
  const current = useWorkspaceStore(state => sessionStatus(state).briefDrafts.get(discussionId));
  // Drafts leave the open-session index immediately. Keep their space until the parent folds.
  const [previous, setPrevious] = useState(current);
  if (!closed && previous !== current) setPrevious(current);
  const drafts = closed ? previous : current;
  return drafts?.map(({ id, title }) => (
    <li inert={closed} key={id ?? "single"}>
      <button type="button" className="draft-brief" aria-label={`Brief: ${title}, Not started`} aria-pressed={shown?.discussionId === discussionId && (id === undefined || shown.briefId === id)} title={`Open brief: ${title}`} onClick={() => onOpen({ discussionId, briefId: id })}>
        <Icon name="brief" small />
        <span className="title">{title}</span>
        <small>Not started</small>
      </button>
      <span className="session-rail" aria-hidden="true" />
    </li>
  ));
}
