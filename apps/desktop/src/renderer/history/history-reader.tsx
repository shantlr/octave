import { isLive, type Entry, type Run } from "@octave/contracts";
import { use, useEffect, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { explainFailure, explainPause } from "../agent-choice.tsx";
import { Icon } from "../controls.tsx";
import { FinishedThreads } from "../conversation/finished-threads.tsx";
import { Files } from "../file-preview.tsx";
import { ImageGroup } from "../image-group.tsx";
import { scopeName } from "../implementation/words.ts";
import { Markdown, OpenSession, Rendered } from "../markdown.tsx";
import { paint, rangeBetween, readText } from "../passages.ts";
import { MessageText } from "../review/message-text.tsx";
import { useWorkspaceStore } from "../workspace.ts";
import { sessionsOf, type HistorySession, type Work } from "./history-model.ts";
import { Labels } from "./history-labels.tsx";
import { useMessages, useScope } from "./use-history.ts";
import { Button } from "../ui/button.tsx";

const kindNames = { discussion: "Discussion", implementation: "Implementation", thread: "Thread" };

interface ReaderProps {
  ref: Ref<HTMLElement>;
  work: Work;
  session: HistorySession;
  words: readonly string[];
  /** The message that a search found. */
  entryId: string | undefined;
  coreStopped: boolean;
  canRead: (id: string) => boolean;
  onRead: (id: string) => void;
  onReopen: (id: string) => Promise<boolean>;
  onOpen: (id: string) => void;
  onClose: () => void;
}

/** A conversation beside the timeline. Nothing here changes the session, apart from Reopen. */
export function Reader({ ref, work, session, words, entryId, coreStopped, canRead, onRead, onReopen, onOpen, onClose }: ReaderProps) {
  const openElsewhere = use(OpenSession);
  const { main } = work;
  const origin = session !== main && session.title !== main.title ? ` from ${main.title}` : "";
  return (
    <section className="history-reader" aria-label="Conversation" tabIndex={-1} ref={ref}>
      <div className="history-bar">
        <div>
          <h2>{session.title}</h2>
          <small><Icon name={session.kind === "implementation" ? "implementation" : "discussion"} small />{kindNames[session.kind]}{origin}</small>
        </div>
        <Labels session={session} />
        <button type="button" className="history-close" aria-label="Close reader" title="Close reader" onClick={onClose}><Icon name="close" /></button>
      </div>
      {work.below.length > 0 && (
        <div className="history-pick" role="group" aria-label="Sessions of this work">
          {sessionsOf(work).map((item) => (
            <button type="button" key={item.id} aria-pressed={item === session} onClick={() => onRead(item.id)}>{item === main ? kindNames[item.kind] : item.name}</button>
          ))}
        </div>
      )}
      {/* A link to other closed work must not reopen it from here. */}
      <OpenSession value={(id) => (canRead(id) ? onRead(id) : openElsewhere?.(id))}>
        <Messages session={session} words={words} entryId={entryId} />
      </OpenSession>
      <Foot work={work} session={session} coreStopped={coreStopped} onReopen={onReopen} onOpen={onOpen} />
    </section>
  );
}

function Foot({ work: { main }, session, coreStopped, onReopen, onOpen }: Pick<ReaderProps, "work" | "session" | "coreStopped" | "onReopen" | "onOpen">) {
  const [hasFailed, setHasFailed] = useState(false);
  const { id, title, isOpen } = session;
  // The tab of a thread is in its discussion, so it would come back to nowhere.
  const isOrphan = session.kind === "thread" && !main.isOpen;
  const reopen = async () => {
    setHasFailed(false);
    const isDone = await onReopen(id);
    setHasFailed(!isDone);
  };
  return (
    <div className="history-foot">
      {hasFailed ? <span role="alert">This session could not be reopened. It is still closed, and you can try again.</span> :
        <span>{isOpen ? "This session is still open." : isOrphan ? "This thread belongs to a closed discussion. Reopen the discussion first to continue it." : "This session is closed. Reopen it to continue."}</span>}
      {isOpen ? <button type="button" className="outline" onClick={() => onOpen(id)}>Go to session</button> :
        <Button type="button" className="outline" aria-label={`Reopen ${title}`} disabled={coreStopped || isOrphan} onClick={reopen}>Reopen</Button>}
    </div>
  );
}

function Messages({ session, words, entryId }: Pick<ReaderProps, "session" | "words" | "entryId">) {
  const { id, implementation } = session;
  const { runs, entries, isLoaded, isLoading, older, problem, loadMore } = useMessages(id);
  const scope = useScope(implementation?.id);
  const talk = useRef<HTMLDivElement>(null);
  const byRun = useMemo(() => Map.groupBy(entries, ({ runId }) => runId), [entries]);
  const files = useMemo(() => ({ discussionId: id }), [id]);

  // The text stays where it is when older messages come in above it. At first, the end is in view, as in an open discussion.
  const height = useRef(0);
  const firstRunId = runs[0]?.id;
  useLayoutEffect(() => {
    const thread = talk.current!;
    if (isLoaded) thread.scrollTop += thread.scrollHeight - height.current;
    height.current = thread.scrollHeight;
  }, [isLoaded, firstRunId, scope.text]);

  /** Until the message that was searched for is in view, or turns out to be gone. */
  const wanted = useRef(entryId);
  useEffect(() => {
    if (wanted.current === undefined || !isLoaded || isLoading || problem) return;
    const message = talk.current!.querySelector(`[data-message="${CSS.escape(wanted.current)}"]`);
    if (!message && older !== null) return loadMore();
    wanted.current = undefined;
    if (!message) return;
    const thread = talk.current!;
    const top = (placesOf(message, words)[0] ?? message).getBoundingClientRect().top;
    thread.scrollTop += top - thread.getBoundingClientRect().top - thread.clientHeight * 0.3;
  });

  useEffect(() => paint("source", words.length ? [...talk.current!.querySelectorAll("[data-message]")].flatMap((message) => placesOf(message, words)) : []), [words, entries]);

  return (
    <div className="history-talk" role="region" aria-label="Messages" tabIndex={0} ref={talk}>
      <Files value={files}>
        <div>
          {isLoaded && older !== null && !problem && <Button type="button" className="quiet earlier" isWorking={isLoading} onClick={loadMore}>Show earlier messages</Button>}
          {problem === "failed" && <p className="history-problem" role="alert">{isLoaded ? "The earlier messages" : "The messages"} could not be loaded. <button type="button" className="outline" onClick={loadMore}>Try again</button></p>}
          {problem === "unreadable" && <p className="history-problem" role="alert">Octave cannot read {isLoaded ? "the earlier" : "the"} messages of this session. They are still saved, and Octave leaves them as they are. The rest of the history works as usual.</p>}
          {implementation && older === null && (isLoaded || problem) && (
            <div className="history-scope" data-message="">
              <p className="history-by">{scopeName(implementation)}</p>
              {scope.hasFailed ? <p className="history-problem" role="alert">This text could not be loaded. <button type="button" className="outline" onClick={scope.retry}>Try again</button></p> :
                <div className="markdown"><Rendered text={scope.text ?? ""} /></div>}
            </div>
          )}
          {runs.map((run) => <ImageGroup key={run.id}><Turn run={run} entries={byRun.get(run.id) ?? []} /></ImageGroup>)}
          {isLoaded && !runs.length && !problem && <p className="history-none">Nothing was written here.</p>}
        </div>
      </Files>
    </div>
  );
}

/** Where words begin like one of those that were searched for. */
function placesOf(message: Element, words: readonly string[]) {
  if (!words.length) return [];
  const rendered = readText(message);
  const pattern = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${words.join("|")})[\\p{L}\\p{M}\\p{N}]*`, "giu");
  return [...rendered.text.matchAll(pattern)].flatMap((match) => rangeBetween(rendered, match.index, match.index + match[0].length) ?? []);
}

function Turn({ run, entries }: { run: Run; entries: Entry[] }) {
  const agentName = useWorkspaceStore((state) => state.workspace?.catalog.backends.find(({ id }) => id === run.agent.backendId)?.name) ?? run.agent.backendId;
  const end = explainEnd(run, agentName, entries.some(({ role }) => role === "agent"));
  return (
    <article>
      {entries.map((entry, index) => {
        if (entry.role === "user") {
          if (run.submissionId.startsWith("finished-") && entry.id === `${run.id}-request`) return <FinishedThreads key={entry.id} run={run} fallback={entry.text} />;
          return <div key={entry.id} className="request" data-message={entry.id}><MessageText text={entry.text} /></div>;
        }
        return (
          <div key={entry.id} data-message={entry.id}>
            {entries[index - 1]?.role !== entry.role && <p className="history-by">{entry.role === "peer" ? "Implementation agent" : agentName}</p>}
            <Markdown text={entry.text} entryId={entry.id} comments={undefined} />
          </div>
        );
      })}
      {end && <p className="history-end">{end}</p>}
    </article>
  );
}

/** Undefined for a reply that arrived whole. */
function explainEnd(run: Run, agentName: string, hasWorked: boolean) {
  if (isLive(run.status)) return "The agent is still working on this.";
  if (run.status === "failed") return explainFailure(run, agentName, hasWorked);
  if (run.pause) return explainPause(run.pause, agentName);
  if (run.status === "cancelled") return "Stopped. What arrived until then is kept.";
  return run.status === "interrupted" ? "Interrupted before the reply was finished." : undefined;
}
