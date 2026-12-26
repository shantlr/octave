import { maxExcerptLength, reviewTreeWidths, reviewViews, type CodeComment, type ReviewBase, type ReviewFile, type ReviewState, type ReviewView } from "@octave/contracts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { CompletionBar, type ReviewSource } from "../completion/completion-bar.tsx";
import { useCompletion } from "../completion/use-completion.ts";
import { Icon } from "../controls.tsx";
import { useResizableWidth } from "../resize.ts";
import { Select } from "../select.tsx";
import { isMac } from "../shortcuts.ts";
import { CodeView, linesOfFile } from "./code-view.tsx";
import { buildRows, countChanges, type LineRange } from "./diff.ts";
import { compareFiles, FileTree, type TreeFile } from "./file-tree.tsx";
import { ImagePreview } from "./image-view.tsx";
import { useNotes } from "./notes.tsx";
import { explainContent, notices, repositoryProblems, statuses, viewNames } from "./review-text.ts";
import { useCommentStates, useLook, useReviewState, useShownFile, type CodeSource, type ShownFile } from "./use-review.ts";

interface PaneProps {
  initialWidth: number;
  onWidth: (width: number) => void;
  discussionId: string;
  wantedId: string | undefined;
  onHandled: () => void;
  onClose: () => void;
}

export function ReviewPane(props: PaneProps) {
  const { review, reload, isStopped } = useReviewState(props.discussionId);
  const pane = useRef<HTMLElement>(null);
  const { width, dividerProps } = useResizableWidth({
    label: "Resize review",
    initial: props.initialWidth,
    limits: { min: 360, max: 4096 },
    side: "right",
    save: async (next) => props.onWidth(next),
    room: () => pane.current!.offsetWidth + pane.current!.parentElement!.querySelector<HTMLElement>(".conversation")!.offsetWidth - 320,
  });
  const [narrow, setNarrow] = useState<boolean>();
  useLayoutEffect(() => {
    const element = pane.current!;
    const measure = () => setNarrow(element.clientWidth <= 700);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.key.toLowerCase() !== "w") return;
      if (event.metaKey !== isMac || event.ctrlKey === isMac || event.altKey || event.shiftKey || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      props.onClose();
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [props.onClose]);

  return (
    <>
      <div className="divider" {...dividerProps} />
      <aside ref={pane} style={{ width }} className="review-pane" aria-label="Code review">
        <button className="quiet close-review" aria-label="Close review" title="Close review" onClick={props.onClose}><Icon name="close" /></button>
        {review && narrow !== undefined ? (
          <Review {...props} review={review} reload={reload} isStopped={isStopped} narrow={narrow} />
        ) : isStopped ? <Message title="Octave stopped working">Quit and start Octave again. Your work is saved.</Message> : null}
      </aside>
    </>
  );
}

interface Place {
  repositoryId: string | null;
  view: ReviewView;
  path: string | null;
}

function Review({ discussionId, review, reload, isStopped, wantedId, onHandled, narrow }: PaneProps & { narrow: boolean; review: ReviewState; reload: () => Promise<void>; isStopped: boolean }) {
  const [place, setPlace] = useState<Place>(() => ({ repositoryId: review.repositoryId, view: review.view, path: review.path }));
  const [isTreeOpen, setIsTreeOpen] = useState(!narrow);
  useEffect(() => setIsTreeOpen(!narrow), [narrow]);
  const root = useRef<HTMLDivElement>(null);
  const [report, setReport] = useState("");
  const { width, dividerProps } = useResizableWidth({ label: "Resize files", initial: review.treeWidth, limits: reviewTreeWidths, side: "left", leftOffset: () => root.current!.getBoundingClientRect().left, save: (next) => window.octave.review.saveTreeWidth(next) });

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
  const { look, lookNow } = useLook(code);
  // A result has other lines than the checkout, so the comments do not fit to it.
  const comments = useMemo(() => (isResult ? [] : review.comments.filter((comment) => comment.repositoryId === repositoryId)), [review.comments, repositoryId, isResult]);
  const states = useCommentStates(discussionId, look?.changes, review.comments);

  const files = useMemo((): TreeFile[] => {
    const changes = look?.changes?.files ?? [];
    /** The old path of a renamed file belongs to its row. */
    const rowOf = ({ path, side }: CodeComment) => (side === "original" ? changes.find(({ oldPath }) => oldPath === path)?.path : undefined) ?? path;
    const counts = Map.groupBy(comments, rowOf);
    const others = [...counts.keys()].filter((path) => !changes.some((change) => change.path === path));
    return [...changes.map((change) => ({ path: change.path, change, commentCount: counts.get(change.path)?.length ?? 0 })), ...others.map((path) => ({ path, change: undefined, commentCount: counts.get(path)!.length }))].sort(compareFiles);
  }, [look?.changes, comments]);

  // The first file opens by itself, but an open one stays open when its changes are gone.
  const [openedPath, setOpenedPath] = useState<string>();
  const isLoaded = look?.changes !== undefined;
  const path = openedPath ?? (isLoaded ? (files.find((file) => file.path === place.path)?.path ?? files[0]?.path) : undefined);
  useEffect(() => {
    if (openedPath === undefined && path !== undefined) setOpenedPath(path);
  }, [openedPath, path]);
  const { shown, show, markShown } = useShownFile(code, path);

  const notes = useNotes({ reload, onReport: setReport, onAdded: () => {
    setReport(`Added to the draft of “${review.discussion.title}”. Nothing was sent.`);
    document.querySelector<HTMLElement>(".code-pane")?.focus({ preventScroll: true });
  } });

  const go = (next: Partial<Place>) => {
    const target = { ...place, path: path ?? null, ...next };
    setPlace(target);
    if (target.repositoryId !== null) void window.octave.review.choose(discussionId, target.repositoryId, target.view, target.path).catch(() => {});
  };
  const openFile = async (next: string) => {
    if (narrow) setIsTreeOpen(false);
    if (next === path) return show();
    setReport("");
    if (!(await notes.keep())) return;
    setOpenedPath(next);
    go({ path: next });
  };
  const chooseRepository = async (next: string) => {
    setReport("");
    if (!(await notes.keep())) return;
    setOpenedPath(undefined);
    go({ repositoryId: next, path: null });
  };
  const chooseSource = async (next: ReviewSource) => {
    setReport("");
    if (next === source || !(await notes.keep())) return;
    setOpenedPath(undefined);
    setChosenSource(next);
  };
  const showView = (view: ReviewView) => go({ view });

  const index = files.findIndex((file) => file.path === path);
  const step = (by: number) => {
    const next = files[index === -1 ? (by > 0 ? 0 : files.length - 1) : index + by];
    if (next) void openFile(next.path);
  };

  const latest = useRef({ showView, view: place.view });
  useLayoutEffect(() => {
    latest.current = { showView, view: place.view };
  });
  useEffect(() => {
    const press = (event: globalThis.KeyboardEvent) => {
      if (!(event.target instanceof Node) || !root.current?.contains(event.target)) return;
      const isWriting = event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]") !== null;
      if (event.key.toLowerCase() !== "d" || event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.defaultPrevented || event.repeat || isWriting) return;
      event.preventDefault();
      const current = reviewViews.indexOf(latest.current.view);
      const next = reviewViews.at((current + (event.shiftKey ? -1 : 1)) % reviewViews.length)!;
      latest.current.showView(next);
      // After a click on a view, its button has the focus. The outline goes along, or it would stay on another view.
      if (document.activeElement?.closest(".views")) document.querySelector<HTMLElement>(`.views [data-view="${next}"]`)?.focus();
    };
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  }, []);

  /** A comment was opened from the discussion. Its repository and its file come first. */
  useEffect(() => {
    const wanted = review.comments.find(({ id }) => id === wantedId);
    if (!wanted) return;
    if (wanted.repositoryId !== repositoryId) {
      if (review.repositories.some(({ id }) => id === wanted.repositoryId)) void chooseRepository(wanted.repositoryId);
      else {
        setReport("The repository of this comment does not belong to the project any more.");
        onHandled();
      }
      return;
    }
    if (isResult) {
      if (!isStarted) return setChosenSource("launch");
      setReport("This work was merged. Its comments belong to the checkout from before.");
      onHandled();
      return;
    }
    if (!isLoaded) return;
    const target = files.find((file) => file.path === wanted.path || (wanted.side === "original" && file.change?.oldPath === wanted.path))?.path ?? wanted.path;
    if (path !== target) return void openFile(target);
    if (shown?.path !== target) return;
    if (narrow) setIsTreeOpen(false);
    // The original is not part of the current file, and a comment there would stand without its lines.
    if (wanted.side === "original" && place.view === "current") showView("unified");
    onHandled();
    void notes.start(wanted);
  }, [wantedId, review, repositoryId, isLoaded, files, path, shown, narrow, isResult, isStarted]);

  const viewedCount = files.filter(({ change }) => change?.viewed === "yes").length;
  const changeCount = look?.changes?.files.length ?? 0;
  const draftCount = review.comments.filter(({ isAdded }) => isAdded).length;
  const change = look?.changes?.files.find((file) => file.path === shown?.path);
  // An answer from before the file was read says nothing about it.
  const isNewer = shown?.file !== undefined && look !== undefined && look.at > shown.at && look.changes !== undefined;
  // A list that was cut says nothing about the files that are not in it.
  const isUnknown = change === undefined && (look?.changes?.omitted ?? 0) > 0;
  const outdated = isNewer && !isUnknown && change?.version !== shown.file!.version ? (change ? "changed" : "gone") : undefined;

  return (
    <div ref={root} className="review">
      <header>
        <div className="origin-discussion">
          <small>{review.isImplementation ? "Implementation · Review code" : "Review for"}{review.discussion.isClosed && (review.isImplementation ? " · Closed" : " the closed discussion")}</small>
          <strong title={review.discussion.title}>{review.discussion.title}</strong>
        </div>
        {review.repositories.length > 0 && (
          <Select
            label="Repository"
            value={repositoryId ?? ""}
            options={review.repositories.map((option) => ({ value: option.id, label: nameRepository(option, review.repositories), description: option.path }))}
            onChange={(id) => void chooseRepository(id)}
          />
        )}
        {look?.changes && <span className="head">{describeHead(look.changes.branch, look.changes.head)}{look.changes.base && ` · ${isStarted ? "compared with" : isResult ? "into" : "since"} ${nameBase(look.changes.base)}`}</span>}
        <span className="report" role="status">
          {isStopped ? "Octave stopped working. Quit and start it again." : report || (draftCount > 0 ? `${draftCount} ${draftCount === 1 ? "comment" : "comments"} in the draft` : "")}
        </span>
      </header>
      {completion.look?.status === "open" && <CompletionBar discussionId={discussionId} preview={completion.look.preview} source={source} disabled={isStopped} onSource={(next) => void chooseSource(next)} onReport={setReport} onChanged={completion.lookNow} />}
      {!repository ? (
        review.repositories.length === 0 ? (
          <Message title="No repository in this project">Add one in the settings of the project. Discussions work without it.</Message>
        ) : (
          <Message title="Choose a repository">Each review looks at one of them.</Message>
        )
      ) : look?.problem && !shown?.file ? (
        <Message title="This repository cannot be read">
          {repositoryProblems[look.problem]} <code>{repository.path}</code>
          <button className="outline" onClick={lookNow}>
            Try again
          </button>
        </Message>
      ) : !look ? (
        <div className="message" />
      ) : files.length === 0 && !shown?.file ? (
        <Message title="No changes">{isResult ? "The files of the destination stay" : "The working tree is"} like {look.changes?.base ? nameBase(look.changes.base) : look.changes?.head ? "HEAD" : "an empty repository"}. This page looks again by itself.</Message>
      ) : (
        <>
          <div className="toolbar">
            <button className="quiet files-button" aria-expanded={isTreeOpen} onClick={() => setIsTreeOpen(!isTreeOpen)}>
              Files · {changeCount}
            </button>
            <div className="views" role="group" aria-label="View">
              {reviewViews.map((view) => (
                <button key={view} data-view={view} aria-pressed={view === place.view} aria-keyshortcuts="D Shift+D" title="D for the next view, Shift+D for the one before" onClick={() => showView(view)}>
                  {viewNames[view]}
                </button>
              ))}
            </div>
            <kbd aria-hidden title="D for the next view, Shift+D for the one before">
              D
            </kbd>
            <span className="progress" role="status" title={isResult ? undefined : `${viewedCount}/${changeCount} viewed`}>
              {!isResult && <>{viewedCount}/{changeCount}<span> viewed</span></>}
            </span>
            <button className="quiet" aria-label="Previous file" title="Previous file" disabled={index === 0 || files.length === 0} onClick={() => step(-1)}>
              <Icon name="back" />
            </button>
            <button className="quiet next" aria-label="Next file" title="Next file" disabled={index === files.length - 1 && index !== -1} onClick={() => step(1)}>
              <Icon name="back" />
            </button>
          </div>
          <div className="workspace">
            {/* Always there, so it can slide in and out, and it keeps its place and its closed folders. */}
            <div className="tree-slot" data-open={isTreeOpen} style={{ "--tree-width": `${width}px` } as CSSProperties}>
              <div className="tree-pane">
                <FileTree files={files} path={path} onOpen={(next) => void openFile(next)} />
                {look.changes && look.changes.omitted > 0 && <p className="omitted">{look.changes.omitted.toLocaleString("en")} more files are not listed.</p>}
              </div>
              <div className="divider" {...dividerProps} />
            </div>
            {shown && (
              <OpenFile
                key={`${shown.key} ${shown.path}`}
                shown={shown}
                view={place.view}
                base={look.changes?.base ?? null}
                problem={look.problem && repositoryProblems[look.problem]}
                outdated={outdated}
                comments={comments.filter((comment) => comment.path === shown.path || (comment.side === "original" && comment.path === shown.file?.oldPath))}
                states={states}
                notes={notes}
                onRefresh={async () => {
                  // Without its row in the tree, there is nothing left to show.
                  if (outdated === "gone" && files.length > 0 && files.every((file) => file.path !== shown.path)) step(1);
                  else if (await notes.keep()) await show();
                }}
                onViewed={isResult ? undefined : async (file, isViewed) => {
                  const result = await window.octave.review.markViewed(discussionId, repository.id, file.path, file.version, isViewed).catch(() => undefined);
                  if (result?.status !== "accepted") return setReport("That was not saved. Try again.");
                  markShown(isViewed);
                  lookNow();
                }}
                onSelect={(file, { side, start, end }, excerpt) => {
                  if (isResult) return setReport(isStarted ? "This work was merged, so it takes no comments any more." : "Comments belong to the changes since launch. Switch to them first.");
                  if (excerpt.length > maxExcerptLength) return setReport("Too many lines for one comment. Mark fewer.");
                  setReport("");
                  const existing = comments.find((comment) => comment.side === side && comment.start === start && comment.end === end && comment.revision.version === file[side].version && comment.path === pathOn(file, side));
                  return notes.start(
                    existing ?? {
                      id: `code-comment-${crypto.randomUUID()}`,
                      discussionId,
                      repositoryId: repository.id,
                      repositoryName: repository.name,
                      path: pathOn(file, side),
                      side,
                      start,
                      end,
                      excerpt,
                      revision: { head: file.head, version: file[side].version!, ...(file.base !== null && { base: file.base }) },
                      text: "",
                      isAdded: false,
                    },
                  );
                }}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}

const pathOn = (file: ReviewFile, side: "original" | "current") => (side === "original" ? (file.oldPath ?? file.path) : file.path);

interface OpenFileProps {
  shown: ShownFile;
  /** What it is compared with, when that is not HEAD. */
  base: ReviewBase | null;
  view: ReviewView;
  problem: string | undefined;
  outdated: "changed" | "gone" | undefined;
  comments: CodeComment[];
  states: ReturnType<typeof useCommentStates>;
  notes: ReturnType<typeof useNotes>;
  onRefresh: () => Promise<void>;
  /** Missing when nothing can be marked. */
  onViewed: ((file: ReviewFile, isViewed: boolean) => Promise<void>) | undefined;
  onSelect: (file: ReviewFile, range: LineRange, excerpt: string) => Promise<void> | void;
}

const noLines = { original: undefined, current: undefined };

function OpenFile({ shown, base, view, problem, outdated, comments, states, notes, onRefresh, onViewed, onSelect }: OpenFileProps) {
  const { file, path } = shown;
  // The same content keeps its lines, so marking a file as viewed does not compare it again.
  const lines = useMemo(() => (file ? linesOfFile(file) : noLines), [file?.version]);
  const counts = useMemo(() => (lines.original && lines.current ? countChanges(buildRows(lines.original, lines.current, "unified")) : undefined), [lines]);
  // The note that is being written is not saved yet.
  const all = useMemo(() => {
    const open = notes.open;
    const isHere = open && (open.path === path || (open.side === "original" && open.path === file?.oldPath));
    return isHere ? [...comments.filter(({ id }) => id !== open.id), open] : comments;
  }, [comments, notes.open, path, file?.oldPath]);

  const [readAt, setReadAt] = useState("");
  useEffect(() => setReadAt(new Date().toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })), [file?.version]);

  return (
    <section className="file-pane" aria-label={path}>
      <div className="file-heading">
        <strong title={path}>
          {file?.oldPath && <span className="old-path">{file.oldPath} → </span>}
          {path}
        </strong>
        {file && file.status !== "changed" && <span className="status-name">{statuses[file.status].name}</span>}
        {(file?.current.type === "link" || (file?.current.type === "absent" && file.original.type === "link")) && <span className="status-name">Link</span>}
        {counts && (
          <span className="counts">
            <ins>+{counts.added}</ins> <del>−{counts.removed}</del>
          </span>
        )}
        {file && onViewed && (
          <button className="mark-viewed" aria-pressed={file.isViewed} onClick={() => void onViewed(file, !file.isViewed)}>
            {file.isViewed && <Icon name="check" />} {file.isViewed ? "Viewed" : "Mark viewed"}
          </button>
        )}
      </div>
      {problem && file && (
        <p className="banner" role="alert">
          {problem} You are still reading the version from {readAt}.
        </p>
      )}
      {outdated && (
        <p className="banner" role="alert">
          <span>
            {outdated === "changed" ? "This file changed on disk." : "This file has no changes any more."} You are still reading the version from {readAt}.
          </span>
          <button className="outline" onClick={() => void onRefresh()}>
            {outdated === "changed" ? "Show the latest" : "Close this version"}
          </button>
        </p>
      )}
      <CodeView lines={lines} view={view} comments={all} states={states} notes={notes} onSelect={(range, excerpt) => (file ? onSelect(file, range, excerpt) : undefined)}>
        {file && <ImagePreview file={file} view={view} />}
        <Explanation shown={shown} base={base} view={view} hasDifference={counts === undefined || counts.added + counts.removed > 0} />
      </CodeView>
    </section>
  );
}

/** Everything about a file that its lines do not show. */
function Explanation({ shown: { file, problem }, base, view, hasDifference }: { shown: ShownFile; base: ReviewBase | null; view: ReviewView; hasDifference: boolean }) {
  const texts: ReactNode[] = [];
  const compared = base ? nameBase(base) : "HEAD";
  if (!file) texts.push(problem === "not-changed" ? `This file has no changes. It is like ${compared}, or it was never part of it.` : repositoryProblems[problem ?? "failed"]);
  else {
    const [before, after] = [explainContent(file.original), explainContent(file.current)];
    if (view !== "current" && before) texts.push(<><b>Original:</b> {before}</>);
    if (after) texts.push(<><b>Current:</b> {after}</>);
    if (file.current.type === "absent" && view === "current") texts.push("This file was deleted, so there is no current version.");
    if (file.status === "index-only") texts.push(`The working tree is like ${compared}, but another version is staged. Unstage it, or a commit will contain it.`);
    if (file.status === "conflicted") texts.push("This file has a merge conflict. You see it with its conflict marks.");
    for (const notice of file.notices) texts.push(notices[notice]);
    const isEmpty = file.current.type === "text" && file.current.text === "";
    if (isEmpty && file.original.type === "absent") texts.push("This file is empty.");
    else if (!hasDifference && file.status === "renamed") texts.push("Renamed without a change of its content.");
    else if (!hasDifference && file.notices.length === 0 && file.status === "changed") texts.push("No line differs.");
  }
  if (texts.length === 0) return null;
  return (
    <ul className="explanation">
      {texts.map((text, index) => (
        <li key={index}>{text}</li>
      ))}
    </ul>
  );
}

function Message({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="message">
      <h1>{title}</h1>
      <p>{children}</p>
    </main>
  );
}

/** Only as long as it has to be to tell two of them apart. */
function nameRepository({ id, name, path, projectName }: ReviewState["repositories"][number], all: ReviewState["repositories"]) {
  const hasTwin = all.some((other) => other.id !== id && other.name === name && other.path !== path);
  const label = hasTwin ? path.split("/").slice(-2).join("/") : name;
  return all.some((other) => other.projectName !== projectName) ? `${label} · ${projectName}` : label;
}

const nameBase = ({ name, commit }: ReviewBase) => `${name} ${commit.slice(0, 7)}`;

function describeHead(branch: string | null, head: string | null) {
  const commit = head === null ? "no commit yet" : head.slice(0, 7);
  return `${branch ?? "no branch"} · ${commit}`;
}
