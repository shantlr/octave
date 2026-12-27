import { reviewViews, type ReviewState, type ReviewView } from "@octave/contracts";
import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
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
  wantedId: string | undefined;
  onHandled: () => void;
  onReport: (text: string) => void;
}

export function useReviewNavigation({ discussionId, review, isStopped, narrow, notes, wantedId, onHandled, onReport }: NavigationOptions) {
  const [place, setPlace] = useState<Place>(() => ({ repositoryId: review.repositoryId, view: review.view, path: review.path }));
  const [isTreeOpen, setIsTreeOpen] = useState(!narrow);
  useEffect(() => setIsTreeOpen(!narrow), [narrow]);

  const repository = review.repositories.find(({ id }) => id === place.repositoryId);
  const repositoryId = repository?.id ?? null;
  const completion = useCompletion(discussionId, review.isImplementation && !isStopped);
  // The checkout of merged work can be gone. What its destination got is still there.
  const isStarted = completion.look?.status === "started";
  const [chosenSource, setChosenSource] = useState<ReviewSource>("launch");
  const hasResult = completion.look?.status === "open" && completion.look.preview.result !== null;
  // A conflict takes the result away.
  const source = isStarted ? "result" : hasResult ? chosenSource : "launch";
  const isResult = source === "result";
  // Until it is clear which one is right, nothing is shown.
  const isKnown = !review.isImplementation || completion.look !== undefined || completion.isUnavailable;
  const code = useMemo((): CodeSource | null => {
    if (repositoryId === null || !isKnown) return null;
    const { review: launch, completion: result } = window.octave;
    return source === "result"
      ? { key: `result ${repositoryId}`, getFiles: () => result.getFiles(discussionId), getFile: (path) => result.getFile(discussionId, path) }
      : { key: `launch ${repositoryId}`, getFiles: () => launch.getFiles(discussionId, repositoryId), getFile: (path) => launch.getFile(discussionId, repositoryId, path) };
  }, [discussionId, repositoryId, source, isKnown]);
  const { look, lookNow, markViewed } = useLook(code);
  // A result has other lines than the checkout, so the comments do not fit to it.
  const comments = useMemo(() => (isResult ? [] : review.comments.filter((comment) => comment.repositoryId === repositoryId)), [review.comments, repositoryId, isResult]);
  const { rootFolder, files, pathFor } = useMemo(() => reviewFiles(look?.changes?.files ?? [], comments), [look?.changes, comments]);

  // The first file opens by itself, but an open one stays open when its changes are gone.
  const [openedPath, setOpenedPath] = useState<string>();
  const isLoaded = look?.changes !== undefined;
  const path = openedPath ?? (isLoaded ? (files.find((file) => file.path === place.path)?.path ?? files[0]?.path) : undefined);
  useEffect(() => {
    if (openedPath === undefined && path !== undefined) setOpenedPath(path);
  }, [openedPath, path]);
  const { shown, show } = useShownFile(code, path);

  const go = (next: Partial<Place>) => {
    const target = { ...place, path: path ?? null, ...next };
    setPlace(target);
    if (target.repositoryId !== null) void window.octave.review.choose(discussionId, target.repositoryId, target.view, target.path).catch(() => {});
  };
  // View changes keep the editor in place. Leaving its file must save it first.
  type Destination = { path: string } | { repositoryId: string } | { source: ReviewSource };
  const navigate = async (next: Destination) => {
    onReport("");
    if (!(await notes.keep())) return;
    if ("path" in next) {
      setOpenedPath(next.path);
      go(next);
    } else {
      setOpenedPath(undefined);
      if ("source" in next) setChosenSource(next.source);
      else go({ repositoryId: next.repositoryId, path: null });
    }
  };
  const openFile = (next: string) => {
    if (narrow) setIsTreeOpen(false);
    return next === path ? show() : navigate({ path: next });
  };
  const showView = (view: ReviewView) => go({ view });
  const index = files.findIndex((file) => file.path === path);
  const previous = index < 0 ? files.at(-1) : files[index - 1];
  const next = files[index + 1];

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return;
    if (event.target.closest("input, textarea, select, [contenteditable]")) return;
    if (event.key.toLowerCase() !== "d" || event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing || event.defaultPrevented || event.repeat) return;
    event.preventDefault();
    const current = reviewViews.indexOf(place.view);
    const next = reviewViews.at((current + (event.shiftKey ? -1 : 1)) % reviewViews.length)!;
    showView(next);
    // Keep the focus outline on the active view when using the shortcut from a view button.
    if (event.target.closest(".views")) event.currentTarget.querySelector<HTMLElement>(`.views [data-view="${next}"]`)?.focus();
  };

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
  }, [wantedId, review, repositoryId, isLoaded, pathFor, path, shown, narrow, isResult, isStarted]);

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
    repository, completion, source, isResult, isStarted,
    chooseRepository: (id: string) => navigate({ repositoryId: id }),
    chooseSource: (value: ReviewSource) => value === source ? onReport("") : navigate({ source: value }),
    look, lookNow, rootFolder, files, comments, path, openFile, shown, outdated, refresh, markViewed,
    stalePath: shown?.file && shown.file.version !== change?.version ? shown.path : undefined,
    view: place.view, showView, onKeyDown,
    isTreeOpen, toggleTree: () => setIsTreeOpen(!isTreeOpen),
    previous: previous && (() => void openFile(previous.path)),
    next: next && (() => void openFile(next.path)),
  };
}
