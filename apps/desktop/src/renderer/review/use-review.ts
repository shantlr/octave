import type { ChangedFile, CodeCommentState, RepositoryChanges, ReviewFile, ReviewResults, ReviewState } from "@octave/contracts";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRepeatedLook } from "../looking.ts";
import { useWorkspaceStore } from "../workspace.ts";
import { changesReview } from "./relevance.ts";

type Rejection = Extract<ReviewResults["review.files"], { status: "rejected" }>["reason"];

/** What the disk said last. `at` is when the question was asked, so it is never taken for newer than it is. */
export interface Look {
  key: string;
  at: number;
  listingId: string | undefined;
  changes: RepositoryChanges | undefined;
  problem: Rejection | undefined;
}

/** What is on the screen. It stays the same until the person asks for the latest version. */
export interface ShownFile {
  key: string;
  path: string;
  at: number;
  file: ReviewFile | undefined;
  problem: Extract<ReviewResults["review.file"], { status: "rejected" }>["reason"] | undefined;
}

/** The saved part of the review: projects, comments and the last place. */
export function useReviewState(discussionId: string) {
  const [review, setReview] = useState<ReviewState>();
  const [isStopped, setIsStopped] = useState(false);
  const shown = useRef<ReviewState>(undefined);
  shown.current = review;
  const latest = useRef(0);
  const isLoading = useRef(false);
  const reload = useCallback(async () => {
    const request = ++latest.current;
    isLoading.current = true;
    const result = await window.octave.review.get(discussionId).catch(() => undefined);
    // A later question was asked after something else had changed.
    if (request !== latest.current) return;
    isLoading.current = false;
    if (result?.status === "loaded") setReview(result.review);
    else setIsStopped(true);
  }, [discussionId]);

  useEffect(() => {
    const stops = [window.octave.onWorkspaceEvent((event) => {
      if (changesReview(event, discussionId, useWorkspaceStore.getState().workspace, isLoading.current ? undefined : shown.current)) void reload();
    }), window.octave.onCoreStopped(() => setIsStopped(true))];
    void reload();
    return () => {
      for (const stop of stops) stop();
    };
  }, [reload]);
  return { review, reload, isStopped };
}

/** Where a review gets its files from. The key changes whenever the same path can mean something else. */
export interface CodeSource {
  key: string;
  getFiles: () => Promise<ReviewResults["review.files"]>;
  getFile: (path: string, listingId?: string) => Promise<ReviewResults["review.file"]>;
}

export function useLook(source: CodeSource | null) {
  const [look, setLook] = useState<Look>();
  const key = source?.key ?? null;
  const writes = useRef(Promise.resolve());
  const lookNow = useRepeatedLook(key, async () => {
    const pending = writes.current;
    await pending;
    const at = performance.now();
    const result = await source!.getFiles().catch(() => undefined);
    const [changes, problem] = result?.status === "loaded" ? [result.changes, undefined] : [undefined, result?.reason ?? "failed"];
    // A newer click already updated the tree and requested another look.
    if (pending !== writes.current) return () => {};
    // An equal list keeps its identity, so nothing is drawn again for it.
    return () => setLook((last) => ({ key: key!, at, problem, listingId: result?.status === "loaded" ? result.listingId : undefined, changes: last?.key === key && JSON.stringify(changes) === JSON.stringify(last.changes) ? last.changes : changes }));
  });
  // Show each click immediately. Persist clicks in order, then reconcile with disk even on rejection.
  const markViewed = (file: ChangedFile, viewed: boolean, save: () => Promise<void>) => {
    setLook((last) => {
      if (last?.key !== key || !last?.changes) return last;
      const files = last.changes.files.map((row): ChangedFile =>
        row.path === file.path && row.version === file.version ? { ...row, viewed: viewed ? "yes" : "no" } : row,
      );
      return { ...last, changes: { ...last.changes, files } };
    });
    writes.current = writes.current.then(save);
    lookNow();
  };

  // Right after a switch, the last answer is still that of the other source.
  return { look: look?.key === key ? look : undefined, lookNow, markViewed };
}

/** Reads the file at a path once. Refreshes keep the same file visible. */
export function useShownFile(source: CodeSource | null, path: string | undefined, listingId: string | undefined) {
  const [shown, setShown] = useState<ShownFile>();
  const latest = useRef(0);

  const show = useCallback(async (listing?: string) => {
    const request = ++latest.current;
    if (source === null || path === undefined) return setShown(undefined);
    const result = await source.getFile(path, listing).catch(() => undefined);
    // Another file was opened in the meantime.
    if (request !== latest.current) return;
    setShown({ key: source.key, path, at: performance.now(), file: result?.status === "loaded" ? result.file : undefined, problem: result?.status === "loaded" ? undefined : (result?.reason ?? "failed") });
  }, [source, path]);

  // A background list update must never reload the file under the reader.
  useLayoutEffect(() => {
    void show(listingId);
    return () => { latest.current++; };
  }, [show]);
  return { shown: shown && shown.key === source?.key && shown.path === path ? shown : undefined, show: () => show() };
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
