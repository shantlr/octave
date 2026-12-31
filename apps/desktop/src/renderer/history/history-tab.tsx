import { maxHistoryQuery, type Project } from "@octave/contracts";
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Icon } from "../controls.tsx";
import { useShortcuts } from "../ui/keys.ts";
import type { WorkspaceData } from "../workspace-state.ts";
import { dayOf, findWork, historyFilters, listWork, markWords, outcomeNames, passesFilter, sessionsOf, timeOf, wordsIn, type FoundWork, type HistoryFilter, type HistorySession, type Passage, type Work } from "./history-model.ts";
import { Labels } from "./history-labels.tsx";
import { Reader } from "./history-reader.tsx";
import { useOpenings, useSearch } from "./use-history.ts";
import "./history.css";

interface HistoryTabProps {
  project: Project;
  workspace: WorkspaceData;
  coreStopped: boolean;
  /** Brings a session back and goes there. False when it stayed closed. */
  onReopen: (id: string) => Promise<boolean>;
  /** Goes to a session that is open. */
  onOpen: (id: string) => void;
}

export function HistoryTab({ project, workspace, coreStopped, onReopen, onOpen }: HistoryTabProps) {
  const { discussions, implementations, briefs } = workspace;
  const works = useMemo(() => listWork({ discussions, implementations, briefs }, project.id), [discussions, implementations, briefs, project.id]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<HistoryFilter>("All");
  const [reading, setReading] = useState<{ id: string; entryId: string | undefined }>();
  const list = useRef<HTMLDivElement>(null);
  const reader = useRef<HTMLElement>(null);
  /** Where the timeline was before an entry was opened. Its rows have other heights beside the reader. */
  const place = useRef(0);

  const version = works.map(({ main, closedAt }) => main.id + closedAt).join();
  const openings = useOpenings(project.id, version);
  const search = useSearch(project.id, query.trim(), version);
  const words = useMemo(() => wordsIn(query), [query]);
  const lineOf = (work: Work) => work.goal ?? openings.get(work.main.id) ?? "";
  const isSearching = query.trim() !== "";
  const listed = works.filter((work) => passesFilter(work, filter));
  const found: FoundWork[] = !isSearching ? listed.map((work) => ({ work, hits: new Map() })) : words.length ? findWork(listed, words, search.matches, lineOf) : [];
  const days = Map.groupBy(found, ({ work }) => dayOf(work.closedAt));

  // Its last session can leave History while it is being read.
  const work = reading && works.find((item) => sessionsOf(item).some(({ id }) => id === reading.id));
  const session = work && sessionsOf(work).find(({ id }) => id === reading.id);
  const shownId = session?.id;

  const rowOf = (id: string) => list.current!.querySelector<HTMLElement>(`[data-session="${CSS.escape(id)}"]`);
  const read = (id: string, entryId?: string) => {
    if (!session) place.current = list.current!.scrollTop;
    setReading({ id, entryId });
  };
  const close = () => setReading(undefined);
  useShortcuts("workspace", session ? [{ key: "Escape", run: close }] : []);

  const previous = useRef<string>(undefined);
  useLayoutEffect(() => {
    const closed = previous.current;
    previous.current = shownId;
    if (shownId !== undefined) {
      const row = rowOf(shownId);
      row?.scrollIntoView({ block: "nearest" });
      // In a narrow window, the reader takes the place of the timeline.
      if (!list.current!.offsetParent) reader.current!.focus();
    } else if (closed !== undefined) {
      list.current!.scrollTop = place.current;
      rowOf(closed)?.focus({ preventScroll: true });
    }
  }, [shownId]);

  const moveWithArrows = (event: KeyboardEvent) => {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    const rows = [...list.current!.querySelectorAll<HTMLElement>("[data-session]")];
    const at = rows.indexOf(event.target as HTMLElement);
    if (!step || at === -1) return;
    event.preventDefault();
    const next = rows[at + step];
    next?.focus();
    if (session) next?.click();
  };

  const row = (item: HistorySession, { work, hits }: FoundWork) => {
    const isMain = item === work.main;
    const hit = hits.get(item.id);
    const line = hit?.passage ?? (isMain ? markWords(lineOf(work), []) : []);
    return (
      <button type="button" className="history-row" data-session={item.id} aria-current={item.id === shownId} onClick={() => read(item.id, hit?.entryId)}>
        <Icon name={item.kind === "implementation" ? "implementation" : "discussion"} small />
        <span className="history-name">
          <Marked passage={markWords(item.name, words)} />
          {line.length > 0 && <small data-hit={hit ? "" : undefined}><Marked passage={line} /></small>}
        </span>
        <Labels session={item} />
        {isMain ? <time className="history-time" dateTime={work.closedAt}>{timeOf(work.closedAt)}</time> : <span className="history-time" />}
      </button>
    );
  };

  return (
    <div className="history-tab" data-reading={session ? "" : undefined}>
      <section className="history-list" aria-label="History" ref={list} onKeyDown={moveWithArrows}>
        <div className="history-column">
          <div className="history-tools">
            <input type="search" placeholder="Search titles and messages" aria-label="Search history" maxLength={maxHistoryQuery} value={query} onChange={({ target }) => setQuery(target.value)} />
            <div className="history-filters" role="group" aria-label="Outcome">
              {historyFilters.map((option) => (
                <button type="button" key={option} aria-pressed={option === filter} onClick={() => setFilter(option)}>{option === "All" ? option : outcomeNames[option]}</button>
              ))}
            </div>
          </div>
          {search.hasFailed && <p className="history-problem" role="alert">Octave could not search the messages. Only titles and goals are compared.</p>}
          {[...days].map(([day, items]) => (
            <section key={day} aria-label={day}>
              <h2 className="history-day">{day}</h2>
              <ul>
                {items.map((item) => (
                  <li key={item.work.main.id} className="history-work" data-linked={item.work.below.length ? "" : undefined}>
                    {row(item.work.main, item)}
                    {item.work.below.length > 0 && <ul className="history-below">{item.work.below.map((below) => <li key={below.id}>{row(below, item)}</li>)}</ul>}
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {found.length === 0 && (
            <p className="history-none" role="status">
              {!works.length ? "Closed discussions appear here." : !isSearching ? "Nothing here yet." : search.isPending ? "Searching…" : "Nothing in history matches these words."}
            </p>
          )}
        </div>
      </section>
      {work && session && (
        <Reader
          key={session.id}
          ref={reader}
          work={work}
          session={session}
          words={words}
          entryId={reading.entryId}
          coreStopped={coreStopped}
          canRead={(id) => works.some((item) => sessionsOf(item).some((other) => other.id === id))}
          onRead={read}
          onReopen={onReopen}
          onOpen={onOpen}
          onClose={close}
        />
      )}
    </div>
  );
}

const Marked = ({ passage }: { passage: Passage }) => passage.map(({ text, isMatch }, index) => (isMatch ? <mark key={index}>{text}</mark> : text));
