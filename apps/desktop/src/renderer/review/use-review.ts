import type { CodeCommentState, RepositoryChanges, ReviewFile, ReviewResults, ReviewState } from "@octave/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

/** After each look at the disk, at least this long, and ten times as long as the look took. */
const pause = 2000;

type Rejection = Extract<ReviewResults["review.files"], { status: "rejected" }>["reason"];

/** What the disk said last. `at` is when the question was asked, so it is never taken for newer than it is. */
export interface Look {
  repositoryId: string;
  at: number;
  changes: RepositoryChanges | undefined;
  problem: Rejection | undefined;
}

/** What is on the screen. It stays the same until the person asks for the latest version. */
export interface ShownFile {
  repositoryId: string;
  path: string;
  at: number;
  file: ReviewFile | undefined;
  problem: Extract<ReviewResults["review.file"], { status: "rejected" }>["reason"] | undefined;
}

/** The saved part of the review: projects, comments and the last place. */
export function useReviewState(discussionId: string) {
  const [review, setReview] = useState<ReviewState>();
  const [isStopped, setIsStopped] = useState(false);
  const reload = useCallback(async () => {
    const result = await window.octave.review.get(discussionId).catch(() => undefined);
    if (result?.status === "loaded") setReview(result.review);
    else setIsStopped(true);
  }, [discussionId]);

  useEffect(() => {
    const stops = [window.octave.onWorkspaceEvent((event) => {
      if (["repositories.changed", "code-comment.changed", "comments.removed", "discussion.changed", "project.changed"].includes(event.type)) void reload();
    }), window.octave.onCoreStopped(() => setIsStopped(true))];
    void reload();
    return () => {
      for (const stop of stops) stop();
    };
  }, [reload]);
  return { review, reload, isStopped };
}

/** Looks at the disk again and again, but not while nobody can see it. */
export function useLook(discussionId: string, repositoryId: string | null) {
  const [look, setLook] = useState<Look>();
  const lookNow = useRef(() => {});

  useEffect(() => {
    if (repositoryId === null) return;
    let isCurrent = true;
    let isLooking = false;
    let isWanted = false;
    let timer: number | undefined;
    const check = async () => {
      if (isLooking) {
        isWanted = true;
        return;
      }
      clearTimeout(timer);
      isLooking = true;
      const at = performance.now();
      if (!document.hidden) {
        const result = await window.octave.review.getFiles(discussionId, repositoryId).catch(() => undefined);
        if (!isCurrent) return;
        const [changes, problem] = result?.status === "loaded" ? [result.changes, undefined] : [undefined, result?.reason ?? "failed"];
        // An equal list keeps its identity, so nothing is drawn again for it.
        setLook((last) => ({ repositoryId, at, problem, changes: last?.repositoryId === repositoryId && JSON.stringify(changes) === JSON.stringify(last.changes) ? last.changes : changes }));
      }
      isLooking = false;
      if (isWanted) {
        isWanted = false;
        void check();
      } else timer = window.setTimeout(check, Math.max(pause, 10 * (performance.now() - at)));
    };
    lookNow.current = () => void check();
    const onFocus = () => void check();
    window.addEventListener("focus", onFocus);
    void check();
    return () => {
      isCurrent = false;
      clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
      lookNow.current = () => {};
    };
  }, [discussionId, repositoryId]);

  // Right after a switch, the last answer is still that of the other repository.
  return { look: look?.repositoryId === repositoryId ? look : undefined, lookNow: useCallback(() => lookNow.current(), []) };
}

/** Reads the file at a path once. The last one stays on the screen until the next one is there. */
export function useShownFile(discussionId: string, repositoryId: string | null, path: string | undefined) {
  const [shown, setShown] = useState<ShownFile>();
  const latest = useRef(0);

  const show = useCallback(async () => {
    const request = ++latest.current;
    if (repositoryId === null || path === undefined) return setShown(undefined);
    const result = await window.octave.review.getFile(discussionId, repositoryId, path).catch(() => undefined);
    // Another file was opened in the meantime.
    if (request !== latest.current) return;
    setShown({ repositoryId, path, at: performance.now(), file: result?.status === "loaded" ? result.file : undefined, problem: result?.status === "loaded" ? undefined : (result?.reason ?? "failed") });
  }, [discussionId, repositoryId, path]);

  useEffect(() => void show(), [show]);
  // A path means something else in another repository.
  return { shown: shown?.repositoryId === repositoryId ? shown : undefined, show, markShown: (isViewed: boolean) => setShown((current) => current && { ...current, file: current.file && { ...current.file, isViewed } }) };
}

/** Compares the comments with the disk whenever one of these values changes. Asks one question at a time, however slow the disk is. */
export function useCommentStates(discussionId: string, ...reasons: unknown[]) {
  const [states, setStates] = useState<Record<string, CodeCommentState>>({});
  const wanted = useRef<string>(undefined);
  const isAsking = useRef(false);
  useEffect(() => {
    wanted.current = discussionId;
    const ask = async () => {
      isAsking.current = true;
      while (wanted.current !== undefined) {
        const id = wanted.current;
        wanted.current = undefined;
        const next = await window.octave.review.checkComments(id).catch(() => undefined);
        // States belong to the ID of a comment, so an answer for another discussion does no harm.
        if (next) setStates((last) => (JSON.stringify(last) === JSON.stringify(next) ? last : next));
      }
      isAsking.current = false;
    };
    if (!isAsking.current) void ask();
  }, [discussionId, ...reasons]);
  return states;
}
