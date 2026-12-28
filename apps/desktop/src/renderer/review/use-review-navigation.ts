import { type ImplementationTurn, type ReviewState, type ReviewView } from "@octave/contracts";
import { useEffect, useMemo, useState } from "react";
import type { ReviewSource } from "../completion/completion-bar.tsx";
import { useCompletion } from "../completion/use-completion.ts";
import type { Notes } from "./notes.tsx";
import { reviewFiles } from "./review-files.ts";
import { useLook, useShownFile, type CodeSource } from "./use-review.ts";

type Place = Pick<ReviewState, "repositoryId" | "view" | "path">;

interface NavigationOptions {
  discussionId: string;
  review: ReviewState;
  isStopped: boolean;
  narrow: boolean;
  notes: Notes;
  turns: ImplementationTurn[];
  /** The turn that somebody chose, here or in the discussion. */
  wantedTurnId: string | undefined;
  onTurn: (runId: string | undefined) => void;
  wantedId: string | undefined;
  onHandled: () => void;
  onReport: (text: string) => void;
}

export function useReviewNavigation({ discussionId, review, isStopped, narrow, notes, turns, wantedTurnId, onTurn, wantedId, onHandled, onReport }: NavigationOptions) {
  const [place, setPlace] = useState<Place>(() => ({ repositoryId: review.repositoryId, view: review.view, path: review.path }));
  const [isTreeOpen, setIsTreeOpen] = useState(!narrow);
  useEffect(() => setIsTreeOpen(!narrow), [narrow]);

  const repository = review.repositories.find(({ id }) => id === place.repositoryId);
  const repositoryId = repository?.id ?? null;
  // Give the first read priority over the independent Git work for the merge preview.
  const [previewReady, setPreviewReady] = useState(review.mergeStarted);
  const completion = useCompletion(discussionId, review.isImplementation && !isStopped && previewReady);
  // The checkout of merged work can be gone. What its destination got is still there.
  const isStarted = completion.look ? completion.look.status === "started" : review.mergeStarted;
  const [chosenSource, setChosenSource] = useState<ReviewSource>("launch");
  const hasResult = completion.look?.status === "open" && completion.look.preview.result !== null;
  // A conflict takes the result away.
  const source = isStarted ? "result" : hasResult ? chosenSource : "launch";
  // One that was released with its session leads back to everything.
  const nextTurnId = turns.find(({ runId, state }) => runId === wantedTurnId && state !== "unavailable")?.runId;
  const [turnId, setTurnId] = useState(nextTurnId);
  const turn = turns.find(({ runId }) => runId === turnId);
  const isTurn = turnId !== undefined;
  const isResult = !isTurn && source === "result";
  // A turn stays the same source, whatever becomes of the merge preview. Otherwise its open file would be read again.
  const wholeSource = isTurn ? undefined : source;
  const code = useMemo((): CodeSource | null => {
    if (repositoryId === null) return null;
    const { review: launch, completion: result } = window.octave;
    // The same source before and after its end, so an open file stays as it is.
    if (turnId !== undefined) return { key: `turn ${turnId}`, getFiles: () => launch.getFiles(discussionId, repositoryId, turnId), getFile: (path) => launch.getFile(discussionId, repositoryId, path, undefined, turnId) };
    return wholeSource === "result"
      ? { key: `result ${repositoryId}`, getFiles: () => result.getFiles(discussionId), getFile: (path) => result.getFile(discussionId, path) }
      : { key: `launch ${repositoryId}`, getFiles: () => launch.getFiles(discussionId, repositoryId), getFile: (path, listingId) => launch.getFile(discussionId, repositoryId, path, listingId) };
  }, [discussionId, repositoryId, wholeSource, turnId]);
  const { look, lookNow, markViewed } = useLook(code);
  useEffect(() => {
    if (turn?.state === "finished") lookNow();
  }, [turn?.state, lookNow]);
  // Neither a result nor a turn has the lines of the checkout, so the comments do not fit to them.
  const hasComments = !isResult && !isTurn;
  const comments = useMemo(() => (!hasComments ? [] : review.comments.filter((comment) => comment.repositoryId === repositoryId)), [review.comments, repositoryId, hasComments]);
  const { rootFolder, files, pathFor } = useMemo(() => reviewFiles(look?.changes?.files ?? [], look?.changes ? comments : []), [look?.changes, comments]);

  // The first file opens by itself, but an open one stays open when its changes are gone.
  const [opened, setOpened] = useState<{ source: CodeSource | null; path: string }>();
  const openedPath = opened?.source === code ? opened.path : undefined;
  const isLoaded = look?.changes !== undefined;
  const path = openedPath ?? (isLoaded ? (files.find((file) => file.path === place.path)?.path ?? files[0]?.path) : undefined);
  useEffect(() => {
    if (openedPath === undefined && path !== undefined) setOpened({ source: code, path });
  }, [code, openedPath, path]);
  const { shown, show } = useShownFile(code, path, openedPath === undefined ? look?.listingId : undefined);

  useEffect(() => {
    if (previewReady || !review.isImplementation) return;
    if (shown || look?.problem || (look && !path) || !repository) return setPreviewReady(true);
    const timer = window.setTimeout(() => setPreviewReady(true), 500);
    return () => clearTimeout(timer);
  }, [previewReady, review.isImplementation, shown, look, path, repository]);

  const go = (next: Partial<Place>) => {
    const target = { ...place, path: path ?? null, ...next };
    setPlace(target);
    if (target.repositoryId !== null) void window.octave.review.choose(discussionId, target.repositoryId, target.view, target.path).catch(() => {});
  };
  // View changes keep the editor in place. Leaving its file must save it first.
  type Destination = { path: string } | { repositoryId: string } | { source: ReviewSource } | { turnId: string | undefined };
  const navigate = async (next: Destination) => {
    onReport("");
    if (!(await notes.keep())) {
      if ("turnId" in next) onTurn(turnId);
      return;
    }
    if ("path" in next) {
      setOpened({ source: code, path: next.path });
      go(next);
    } else {
      setOpened(undefined);
      if ("turnId" in next) {
        // The same file comes first, where it is there as well.
        setPlace((last) => ({ ...last, path: path ?? last.path }));
        setTurnId(next.turnId);
      } else if ("source" in next) setChosenSource(next.source);
      else go({ repositoryId: next.repositoryId, path: null });
    }
  };
  useEffect(() => {
    if (nextTurnId !== turnId) void navigate({ turnId: nextTurnId });
  }, [nextTurnId, turnId]);
  const openFile = (next: string) => {
    if (narrow) setIsTreeOpen(false);
    return next === path ? show() : navigate({ path: next });
  };
  const showView = (view: ReviewView) => go({ view });
  const index = files.findIndex((file) => file.path === path);
  const next = files[index + 1];

  /** A comment was opened from the discussion. Its repository and its file come first. */
  useEffect(() => {
    const wanted = review.comments.find(({ id }) => id === wantedId);
    if (!wanted) return;
    if (wanted.repositoryId !== repositoryId) {
      if (review.repositories.some(({ id }) => id === wanted.repositoryId)) void navigate({ repositoryId: wanted.repositoryId });
      else {
        onReport("The repository of this comment does not belong to the project any more.");
        onHandled();
      }
      return;
    }
    if (isTurn) return onTurn(undefined);
    if (isResult) {
      if (!isStarted) return setChosenSource("launch");
      onReport("This work was merged. Its comments belong to the checkout from before.");
      onHandled();
      return;
    }
    if (!isLoaded) return;
    const target = pathFor(wanted);
    if (path !== target) return void openFile(target);
    if (shown?.path !== target) return;
    if (narrow) setIsTreeOpen(false);
    // The original is not part of the current file, and a comment there would stand without its lines.
    if (wanted.side === "original" && place.view === "current") showView("unified");
    onHandled();
    void notes.start(wanted);
  }, [wantedId, review, repositoryId, isLoaded, pathFor, path, shown, narrow, isTurn, isResult, isStarted]);

  const change = look?.changes?.files.find((file) => file.path === shown?.path);
  // An answer from before the file was read says nothing about it.
  const isNewer = shown?.file !== undefined && look !== undefined && look.at > shown.at && look.changes !== undefined;
  // A list that was cut says nothing about the files that are not in it.
  const isUnknown = change === undefined && (look?.changes?.omitted ?? 0) > 0;
  const outdated: "changed" | "gone" | undefined = isNewer && !isUnknown && change?.version !== shown.file!.version ? (change ? "changed" : "gone") : undefined;

  const refresh = async () => {
    // Without its row in the tree, there is nothing left to show.
    if (outdated === "gone" && next && files.every((file) => file.path !== shown?.path)) await openFile(next.path);
    else if (await notes.keep()) await show();
  };

  return {
    repository, completion, source: isTurn ? undefined : source, turn, turnId, isTurn, isResult, isStarted,
    chooseRepository: (id: string) => navigate({ repositoryId: id }),
    chooseSource: (value: ReviewSource) => {
      if (isTurn) {
        setChosenSource(value);
        onTurn(undefined);
      } else if (value === source) onReport("");
      else void navigate({ source: value });
    },
    look, lookNow, rootFolder, files, comments, path, openFile, shown, outdated, refresh, markViewed,
    stalePath: shown?.file && shown.file.version !== change?.version ? shown.path : undefined,
    view: place.view, showView,
    isTreeOpen, toggleTree: () => setIsTreeOpen(!isTreeOpen),
  };
}
