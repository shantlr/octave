import { plainLine, type HistoryMatch, type HistoryPage } from "@octave/contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import { wordsOf } from "../review/message-text.tsx";
import type { Work } from "./history-model.ts";

/** More than a project has on one screen, and few enough for one answer. */
const topicsAtOnce = 500;

/** What each of these was about, as one line. The goal of a brief, or else the first message. Each work is asked about once, and again after another part of it was closed. */
export function useTopics(works: readonly Work[]) {
  const [lines, setLines] = useState<ReadonlyMap<string, string>>(new Map());
  const asked = useRef(new Map<string, string>());
  useEffect(() => {
    const missing = works.filter(({ main, closedAt }) => asked.current.get(main.id) !== closedAt);
    for (let start = 0; start < missing.length; start += topicsAtOnce) {
      const part = missing.slice(start, start + topicsAtOnce);
      for (const { main, closedAt } of part) asked.current.set(main.id, closedAt);
      window.octave.getHistoryTopics(part.map(({ main }) => main.id)).then((topics) => {
        setLines((current) => new Map([...current, ...topics.map(({ discussionId, goal, opening }): [string, string] => [discussionId, goal ?? plainLine(wordsOf(opening ?? ""))])]));
      }, () => {
        // Without them, the titles still say what each entry is. The next change of the list tries again.
        for (const { main } of part) asked.current.delete(main.id);
      });
    }
  }, [works]);
  return lines;
}

/** What an implementation had to do. Only its reader shows all of it. */
export function useScope(implementationId: string | undefined) {
  const [scope, setScope] = useState<{ text?: string; hasFailed: boolean }>({ hasFailed: false });
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (implementationId === undefined) return;
    let isCurrent = true;
    setScope({ hasFailed: false });
    window.octave.getHistoryScope(implementationId).then(
      (text) => { if (isCurrent) setScope(text === null ? { hasFailed: true } : { text, hasFailed: false }); },
      () => { if (isCurrent) setScope({ hasFailed: true }); },
    );
    return () => { isCurrent = false; };
  }, [implementationId, tries]);
  return { ...scope, retry: () => setTries((count) => count + 1) };
}

/** Shorter than the pause between two words, and longer than the one between two letters. */
const typingPause = 120;
const noMatches: ReadonlyMap<string, HistoryMatch> = new Map();

/** Only the answer to the latest search counts. Until it is there, the one before stays, so that the list does not jump. */
export function useSearch(projectId: string, query: string, version: string) {
  const [answer, setAnswer] = useState<{ query: string; matches: ReadonlyMap<string, HistoryMatch>; hasFailed: boolean }>({ query: "", matches: noMatches, hasFailed: false });
  useEffect(() => {
    if (query === "") return setAnswer({ query, matches: noMatches, hasFailed: false });
    let isCurrent = true;
    const timer = setTimeout(() => {
      window.octave.searchHistory(projectId, query).then(
        (found) => { if (isCurrent) setAnswer({ query, matches: new Map(found.map((match) => [match.discussionId, match])), hasFailed: false }); },
        () => { if (isCurrent) setAnswer({ query, matches: noMatches, hasFailed: true }); },
      );
    }, typingPause);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [projectId, query, version]);
  return { matches: query === "" ? noMatches : answer.matches, hasFailed: answer.hasFailed && query !== "", isPending: answer.query !== query };
}

/** The saved messages of one session, from the end. Nothing of it goes into the workspace, so a closed session stays closed. */
export function useMessages(discussionId: string) {
  const [pages, setPages] = useState<HistoryPage[]>([]);
  const [problem, setProblem] = useState<"unreadable" | "failed">();
  /** Each new object is one request. */
  const [request, setRequest] = useState<{ before: number | null } | undefined>({ before: null });
  useEffect(() => {
    if (!request) return;
    let isCurrent = true;
    window.octave.getHistory(discussionId, request.before).catch(() => undefined).then((result) => {
      if (!isCurrent) return;
      setRequest(undefined);
      if (result?.status === "loaded") setPages((current) => [result.page, ...current]);
      else setProblem(result?.reason === "unreadable" ? "unreadable" : "failed");
    });
    return () => { isCurrent = false; };
  }, [discussionId, request]);
  const older = pages[0]?.older ?? null;
  return {
    runs: useMemo(() => pages.flatMap((page) => page.runs), [pages]),
    entries: useMemo(() => pages.flatMap((page) => page.entries), [pages]),
    isLoaded: pages.length > 0,
    isLoading: request !== undefined,
    older,
    problem,
    /** Also after a failure. */
    loadMore: () => {
      if (request) return;
      setProblem(undefined);
      setRequest({ before: older });
    },
  };
}
