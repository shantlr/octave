import { maxExcerptLength, reviewTreeWidths, reviewViews, type ReviewFile, type ReviewState } from "@octave/contracts";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { CompletionBar } from "../completion/completion-bar.tsx";
import { Icon } from "../controls.tsx";
import { useResizableWidth } from "../resize.ts";
import { Select } from "../select.tsx";
import { isMac } from "../shortcuts.ts";
import { FileTree } from "./file-tree.tsx";
import { useNotes } from "./notes.tsx";
import { OpenFile } from "./open-file.tsx";
import { nameBase, repositoryProblems, viewNames } from "./review-text.ts";
import { useCommentStates, useReviewState } from "./use-review.ts";
import { useReviewNavigation } from "./use-review-navigation.ts";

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

function Review({ discussionId, review, reload, isStopped, wantedId, onHandled, narrow }: PaneProps & { narrow: boolean; review: ReviewState; reload: () => Promise<void>; isStopped: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const [report, setReport] = useState("");
  const { width, dividerProps } = useResizableWidth({
    label: "Resize files",
    initial: review.treeWidth,
    limits: reviewTreeWidths,
    side: "left",
    leftOffset: () => root.current!.getBoundingClientRect().left,
    room: () => Math.floor(root.current!.clientWidth * (narrow ? 0.85 : 0.6)),
    save: (next) => window.octave.review.saveTreeWidth(next),
  });

  const notes = useNotes({ reload, onReport: setReport, onAdded: () => {
    setReport(`Added to the draft of “${review.discussion.title}”. Nothing was sent.`);
    document.querySelector<HTMLElement>(".code-pane")?.focus({ preventScroll: true });
  } });

  const navigation = useReviewNavigation({ discussionId, review, isStopped, narrow, notes, wantedId, onHandled, onReport: setReport });
  const { repository, completion, isStarted, isResult, source, look, files, path, comments, shown, outdated } = navigation;
  const states = useCommentStates(discussionId, look?.changes, review.comments);
  const viewedCount = files.filter(({ change }) => change?.viewed === "yes").length;
  const changeCount = look?.changes?.files.length ?? 0;
  const draftCount = review.comments.filter(({ isAdded }) => isAdded).length;

  return (
    <div ref={root} className="review" onKeyDown={navigation.onKeyDown}>
      <header>
        <div className="origin-discussion">
          <small>{review.isImplementation ? "Implementation · Review code" : "Review for"}{review.discussion.isClosed && (review.isImplementation ? " · Closed" : " the closed discussion")}</small>
          <strong title={review.discussion.title}>{review.discussion.title}</strong>
        </div>
        {review.repositories.length > 0 && (
          <Select
            label="Repository"
            value={repository?.id ?? ""}
            options={review.repositories.map((option) => ({ value: option.id, label: nameRepository(option, review.repositories), description: option.path }))}
            onChange={navigation.chooseRepository}
          />
        )}
        {look?.changes && <span className="head">{describeHead(look.changes.branch, look.changes.head)}{look.changes.base && ` · ${isStarted ? "compared with" : isResult ? "into" : "since"} ${nameBase(look.changes.base)}`}</span>}
        <span className="report" role="status">
          {isStopped ? "Octave stopped working. Quit and start it again." : report || (draftCount > 0 ? `${draftCount} ${draftCount === 1 ? "comment" : "comments"} in the draft` : "")}
        </span>
      </header>
      {completion.look?.status === "open" && <CompletionBar discussionId={discussionId} preview={completion.look.preview} source={source} disabled={isStopped} onSource={navigation.chooseSource} onReport={setReport} onChanged={completion.lookNow} />}
      {!repository ? (
        review.repositories.length === 0 ? (
          <Message title="No repository in this project">Add one in the settings of the project. Discussions work without it.</Message>
        ) : (
          <Message title="Choose a repository">Each review looks at one of them.</Message>
        )
      ) : look?.problem && !shown?.file ? (
        <Message title="This repository cannot be read">
          {repositoryProblems[look.problem]} <code>{repository.path}</code>
          <button className="outline" onClick={navigation.lookNow}>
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
            <button className="quiet files-button" aria-expanded={navigation.isTreeOpen} onClick={navigation.toggleTree}>
              <Icon name="panel" /> Files · {changeCount}
            </button>
            <div className="views" role="group" aria-label="View">
              {reviewViews.map((view) => (
                <button key={view} data-view={view} aria-pressed={view === navigation.view} aria-keyshortcuts="D Shift+D" title="D for the next view, Shift+D for the one before" onClick={() => navigation.showView(view)}>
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
            <button className="quiet" aria-label="Previous file" title="Previous file" disabled={!navigation.previous} onClick={navigation.previous}>
              <Icon name="back" />
            </button>
            <button className="quiet next" aria-label="Next file" title="Next file" disabled={!navigation.next} onClick={navigation.next}>
              <Icon name="back" />
            </button>
          </div>
          <div className="workspace">
            {/* Always there, so it can slide in and out, and it keeps its place and its closed folders. */}
            <div className="tree-slot" data-open={navigation.isTreeOpen} style={{ "--tree-width": `${width}px` } as CSSProperties}>
              <div className="tree-pane">
                <FileTree
                  root={navigation.rootFolder}
                  path={path}
                  onOpen={navigation.openFile}
                  stalePath={navigation.stalePath}
                  onViewed={isResult ? undefined : (file, isViewed) => navigation.markViewed(file, isViewed, async () => {
                    const result = await window.octave.review.markViewed(discussionId, repository.id, file.path, file.version, isViewed).catch(() => undefined);
                    if (result?.status !== "accepted") return setReport("That was not saved. Try again.");
                  })}
                />
                {look.changes && look.changes.omitted > 0 && <p className="omitted">{look.changes.omitted.toLocaleString("en")} more files are not listed.</p>}
              </div>
              <div className="divider" {...dividerProps} />
            </div>
            {shown && (
              <OpenFile
                key={`${shown.key} ${shown.path}`}
                shown={shown}
                view={navigation.view}
                base={look.changes?.base ?? null}
                problem={look.problem && repositoryProblems[look.problem]}
                outdated={outdated}
                comments={comments.filter((comment) => comment.path === shown.path || (comment.side === "original" && comment.path === shown.file?.oldPath))}
                states={states}
                notes={notes}
                onRefresh={navigation.refresh}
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

function describeHead(branch: string | null, head: string | null) {
  const commit = head === null ? "no commit yet" : head.slice(0, 7);
  return `${branch ?? "no branch"} · ${commit}`;
}
