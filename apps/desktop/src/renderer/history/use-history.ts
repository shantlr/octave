import type { HistoryMatch, HistoryPage } from "@octave/contracts";
import { useEffect, useMemo, useState } from "react";
import { wordsOf } from "../review/message-text.tsx";
import { plainLine } from "./history-model.ts";

/** The first message of each discussion as one line. `version` changes with the sessions that are listed. */
export function useOpenings(projectId: string, version: string) {
  const [lines, setLines] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    let isCurrent = true;
    // Without them, the titles still say what each entry is.
    window.octave.getHistoryOpenings(projectId).then((openings) => {
      if (isCurrent) setLines(new Map(openings.map(({ discussionId, text }) => [discussionId, plainLine(wordsOf(text))])));
    }, () => {});
    return () => { isCurrent = false; };
  }, [projectId, version]);
  return lines;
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
