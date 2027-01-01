import type { Discussion, Project } from "@octave/contracts";
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useShallow } from "zustand/react/shallow";
import { Icon } from "./controls.tsx";
import { needsYou, recentRows } from "./recent-rows.ts";
import "./recent-sessions.css";
import type { Parents } from "./session-families.ts";
import { SessionLabel } from "./session-label.tsx";
import type { SessionButton } from "./session-selection.tsx";
import { sessionStatus } from "./session-status.ts";
import { useWorkspaceStore } from "./workspace.ts";

const nobody: readonly string[] = [];

function navigateRows(event: KeyboardEvent<HTMLUListElement>) {
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
  event.preventDefault();
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".discussion"));
  rows[rows.findIndex((row) => row === event.target) + (event.key === "ArrowUp" ? -1 : 1)]?.focus();
}

/** Above the projects: where the person wrote last, and below that whatever else waits for them. */
export function RecentSessions({ open, parents, projects, selectedId, sessionButton, onSelect }: {
  /** Every open session, without side threads. */
  open: Discussion[];
  parents: Parents;
  projects: Project[];
  selectedId: string | undefined;
  sessionButton: SessionButton;
  onSelect: (id: string) => void;
}) {
  const listId = useId();
  const list = useRef<HTMLUListElement>(null);
  const [isFolded, setIsFolded] = useState(false);
  const recentIds = useWorkspaceStore((state) => state.workspace?.recentSessions ?? nobody);
  // Most changes of a status are none of its business.
  const alerts = useWorkspaceStore(useShallow((state) => [...sessionStatus(state).statuses].flatMap(([id, status]) => (needsYou(status) ? [id] : []))));
  const [waited, setWaited] = useState<readonly string[]>(nobody);
  const { recent, waiting } = recentRows(open, recentIds, alerts, waited);
  const waitingIds = waiting.map(({ id }) => id);
  if (waitingIds.join() !== waited.join()) setWaited(waitingIds);

  const rows = [...recent, ...waiting];
  const isListed = rows.some(({ id }) => id === selectedId);
  // Also when a draft brings the selected session here, or when the list unfolds.
  useLayoutEffect(() => {
    if (isListed && !isFolded) list.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  }, [isListed, isFolded]);

  if (rows.length === 0) return null;
  return (
    <section className="recent-sessions" aria-label="Recent sessions">
      <button className="recent-toggle" aria-expanded={!isFolded} aria-controls={listId} onClick={() => setIsFolded(!isFolded)}>
        <span>Recent<span className="recent-word"> sessions</span></span>
        {waiting.length > 0 && <span className="recent-waiting">{waiting.length === 1 ? "1 more needs you" : `${waiting.length} more need you`}</span>}
        <Icon name="down" small />
      </button>
      <div id={listId} className="recent-reveal" inert={isFolded}>
        <ul ref={list} className="recent-list" onKeyDown={navigateRows}>
          {rows.map((session) => (
            <li key={session.id}>
              <button className="discussion" aria-current={session.id === selectedId} {...sessionButton(session.id, () => onSelect(session.id))}>
                {/* Each session has a row of its own here, so none speaks for those below it. */}
                <SessionLabel discussion={session} project={projects.find(({ id }) => id === session.homeProjectId)?.name ?? ""} selected={session.id === selectedId} implementation={parents.has(session.id)} grouped collapsed={false} />
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
