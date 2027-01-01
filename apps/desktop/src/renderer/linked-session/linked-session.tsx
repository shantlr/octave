import type { Discussion } from "@octave/contracts";
import { useLayoutEffect, useMemo, useRef } from "react";
import { Icon } from "../controls.tsx";
import { Files } from "../file-preview.tsx";
import { SavedTurn } from "../history/saved-turn.tsx";
import { useMessages, useScope } from "../history/use-history.ts";
import { ImageGroup } from "../image-group.tsx";
import { scopeName } from "../implementation/words.ts";
import { Rendered } from "../markdown.tsx";
import type { DiscussionPanes } from "../panes.ts";
import { RightPane } from "../right-pane.tsx";
import { returnToLink, SessionKind } from "../session-link.tsx";
import { Button } from "../ui/button.tsx";
import { useSlow } from "../use-slow.ts";
import { useWorkspaceStore } from "../workspace.ts";
import "./linked-session.css";
import { useTranscriptScroll } from "./use-transcript-scroll.ts";

const widths = { min: 280, max: 800 };

interface LinkedSessionProps {
  discussionId: string;
  sessionId: string;
  /** New with each click on a link. Undefined when the pane was already there, so it leaves the focus alone. */
  opened: object | undefined;
  panes: DiscussionPanes;
  onOpen: (sessionId: string) => unknown;
}

/** A linked session beside the discussion that mentions it. Nothing here changes either of them. */
export function LinkedSession({ discussionId, sessionId, opened, panes, onOpen }: LinkedSessionProps) {
  const session = useWorkspaceStore((state) => state.workspace?.discussions.find(({ id }) => id === sessionId));
  const pane = useRef<HTMLElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const link = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    if (!opened) return;
    // A link in the pane itself goes away with what it opens, so the one in the discussion stays the way back.
    const from = document.activeElement;
    if (from instanceof HTMLAnchorElement && !pane.current!.contains(from)) link.current = from;
    (openButton.current ?? closeButton.current!).focus({ preventScroll: true });
  }, [opened]);

  const close = () => {
    const hadFocus = pane.current!.contains(document.activeElement);
    panes.close(discussionId);
    if (hadFocus && link.current) returnToLink(link.current);
  };

  return (
    <RightPane ref={pane} className="linked-session" label="Session preview" resizeLabel="Resize session preview" initialWidth={panes.sessionWidth ?? 370} limits={widths} onWidth={async (next) => panes.setSessionWidth(next)} onClose={close}>
      <header>
        <span>Transcript · Read only</span>
        <button ref={closeButton} type="button" className="quiet" aria-label="Close session preview" title="Close (Esc)" onClick={close}>
          <Icon name="close" />
        </button>
      </header>
      {session ? (
        <>
          <div className="about">
            <SessionKind session={session} />
            <h2>{session.title}</h2>
          </div>
          {/* Each session starts anew, so an answer for the one before has nowhere to go. */}
          <Transcript key={sessionId} session={session} />
          <footer>
            <Button ref={openButton} type="button" className="primary" onClick={() => onOpen(sessionId)}>
              Open discussion <Icon name="leave" small />
            </Button>
          </footer>
        </>
      ) : (
        <p className="nothing">Session unavailable</p>
      )}
    </RightPane>
  );
}

function Transcript({ session: { id, title } }: { session: Discussion }) {
  const implementation = useWorkspaceStore((state) => state.workspace?.implementations.find((work) => work.discussionId === id));
  const { runs, entries, isLoaded, isLoading, older, problem, loadMore } = useMessages(id);
  // After a failure, only the button tries again.
  const { region, loadOlder } = useTranscriptScroll({ canLoad: isLoaded && older !== null && !isLoading && !problem, load: loadMore });
  const byRun = useMemo(() => Map.groupBy(entries, ({ runId }) => runId), [entries]);
  const files = useMemo(() => ({ discussionId: id }), [id]);
  const isSlow = useSlow(isLoading && !isLoaded);
  const isComplete = isLoaded && older === null;
  // It stands above the first message, so nobody needs it before.
  const scope = useScope(isComplete ? implementation?.id : undefined);

  const retry = () => {
    // The button goes away. Without a new place, the next Tab would start at the top of the window.
    region.ref.current!.focus({ preventScroll: true });
    if (isLoaded) loadOlder();
    else loadMore();
  };

  return (
    <div className="transcript" role="region" aria-label={`Transcript of ${title}`} aria-busy={isLoading} tabIndex={0} {...region}>
      <Files value={files}>
        <div>
          {problem ? (
            <p className="problem" role="alert">
              {problem === "failed" ? `The ${isLoaded ? "older " : ""}messages could not be loaded.` : `Octave cannot read the ${isLoaded ? "older " : ""}messages of this session. They are still saved.`}
              {problem === "failed" && <button type="button" className="outline" onClick={retry}>Try again</button>}
            </p>
          ) : (
            <p className="marker" role="status">
              {!isLoaded ? isSlow && "Loading messages…" : isLoading ? "Loading older messages…" : older !== null ? "Scroll up for older messages" : runs.length > 0 || implementation ? "Beginning of discussion" : "Nothing was written here."}
            </p>
          )}
          {implementation && isComplete && (
            <div className="scope">
              <p className="history-by">{scopeName(implementation)}</p>
              {scope.hasFailed ? (
                <p className="problem" role="alert">
                  This text could not be loaded.
                  <button type="button" className="outline" onClick={scope.retry}>Try again</button>
                </p>
              ) : <div className="markdown"><Rendered text={scope.text ?? ""} /></div>}
            </div>
          )}
          {runs.map((run) => <ImageGroup key={run.id}><SavedTurn run={run} entries={byRun.get(run.id) ?? []} namesAgent={false} /></ImageGroup>)}
        </div>
      </Files>
    </div>
  );
}
