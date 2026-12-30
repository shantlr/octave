import { useShortcuts } from "../ui/keys.ts";
import { maxExcerptLength, reviewTreeWidths, reviewViews, type ReviewFile, type ReviewState } from "@octave/contracts";
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { CompletionBar } from "../completion/completion-bar.tsx";
import { Icon } from "../controls.tsx";
import { ResizeHandle } from "../resize-handle.tsx";
import { RightPane } from "../right-pane.tsx";
import { Select } from "../select.tsx";
import { useSlow } from "../use-slow.ts";
import { FileTree } from "./file-tree.tsx";
import { LocalSnapshot } from "./local-snapshot.tsx";
import { useNotes } from "./notes.tsx";
import { OpenFile } from "./open-file.tsx";
import { nameBase, repositoryProblems, viewNames } from "./review-text.ts";
import { useCommentStates, useReviewState } from "./use-review.ts";
import { useReviewNavigation } from "./use-review-navigation.ts";
import { TurnScope } from "./turn-changes.tsx";
import { reviewKeys } from "../shortcuts.ts";
import { useWorkspaceStore } from "../workspace.ts";

interface PaneProps {
  focusOnOpen: boolean;
  initialWidth: number;
  onWidth: (width: number) => void;
  discussionId: string;
  turnId: string | undefined;
  onTurn: (runId: string | undefined) => void;
  wantedId: string | undefined;
  onHandled: () => void;
  onClose: () => void;
}

export function ReviewPane(props: PaneProps) {
  const { review, reload, isStopped } = useReviewState(props.discussionId);
  const pane = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (props.focusOnOpen) pane.current?.focus({ preventScroll: true });
  }, [props.focusOnOpen]);
  const [narrow, setNarrow] = useState<boolean>();
  useLayoutEffect(() => {
    const element = pane.current!;
    const measure = () => setNarrow(element.clientWidth <= 700);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);

  useShortcuts("workspace", [{ key: "w", mod: true, editing: true, run: props.onClose }]);

  // Always taken in here, so without a button to press they do nothing, and never reach what has the same key elsewhere.
  useShortcuts(pane, Object.values(reviewKeys).map((shortcut) => ({
    ...shortcut, run: () => pane.current?.querySelector<HTMLButtonElement>(`.completion [data-shortcut="${shortcut.key}"]`)?.click(),
  })));

  return (
    // It takes the focus on a click beside its controls, so its keys work from anywhere in it.
    <RightPane ref={pane} tabIndex={-1} className="review-pane" label="Review code" resizeLabel="Resize review" initialWidth={props.initialWidth} limits={{ min: 360, max: 4096 }} onWidth={async (next) => props.onWidth(next)} onClose={props.onClose}>
      <button className="quiet close-review" aria-label="Close review" title="Close review (Esc)" onClick={props.onClose}><Icon name="close" /></button>
      {review && narrow !== undefined ? (
        <Review {...props} review={review} reload={reload} isStopped={isStopped} narrow={narrow} />
      ) : isStopped ? <Message title="Octave stopped working">Quit and start Octave again. Your work is saved.</Message> : null}
    </RightPane>
  );
}

function Review({ discussionId, review, reload, isStopped, turnId, onTurn, wantedId, onHandled, narrow }: PaneProps & { narrow: boolean; review: ReviewState; reload: () => Promise<void>; isStopped: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const [report, setReport] = useState("");
  // Kept here, because the tree goes away while there is nothing to list.
  const treeWidth = useRef(review.treeWidth);
  const treeSlot = useRef<HTMLDivElement>(null);

  const notes = useNotes({ reload, onReport: setReport, onAdded: () => {
    setReport(`Added to the draft of “${review.discussion.title}”. Nothing was sent.`);
    document.querySelector<HTMLElement>(".code-pane")?.focus({ preventScroll: true });
  } });

  const allTurns = useWorkspaceStore((state) => state.workspace!.turns);
  const turns = useMemo(() => allTurns.filter((turn) => turn.discussionId === discussionId), [allTurns, discussionId]);
  const navigation = useReviewNavigation({ discussionId, review, isStopped, narrow, notes, turns, wantedTurnId: turnId, onTurn, wantedId, onHandled, onReport: setReport });
  const { repository, completion, isStarted, isResult, isTurn, turn, turnId: shownTurnId, source, look, files, path, comments, shown, outdated } = navigation;
  useShortcuts(root, [false, true].map(shift => ({
    key: "d", shift, run: () => {
      const current = reviewViews.indexOf(navigation.view);
      const next = reviewViews.at((current + (shift ? -1 : 1)) % reviewViews.length)!;
      navigation.showView(next);
      if (document.activeElement?.closest(".views")) root.current?.querySelector<HTMLElement>(`.views [data-view="${next}"]`)?.focus();
    },
  })));
  const states = useCommentStates(discussionId, look?.changes, review.comments);
  const preview = completion.look?.status === "open" ? completion.look.preview : undefined;
  const runnerId = useWorkspaceStore(state => state.workspace?.discussions.find(d => d.id === discussionId)?.runnerId);
  const runner = useWorkspaceStore(state => state.workspace?.runners?.find(r => r.id === runnerId));
  const implementation = useWorkspaceStore(state => state.workspace?.implementations.find(i => i.discussionId === discussionId));
  const changes = look?.changes;
  const head = isTurn ? undefined : changes && (changes.head?.slice(0, 7) ?? "no commit yet") +
    (changes.base ? ` · ${isStarted ? "compared with" : isResult ? "into" : "since"} ${nameBase(changes.base)}` : "");
  const base = changes?.base;
  const comparedWith = !base ? "HEAD" : isTurn ? base.name : nameBase(base);
  const viewedCount = files.filter(({ change }) => change?.viewed === "yes").length;
  const changeCount = look?.changes?.files.length ?? 0;
  const loading = useSlow(navigation.isWaiting || !navigation.isReady);
  const draftCount = review.comments.filter(({ isAdded }) => isAdded).length;

  const header = (
    <header>
      <div className="origin-discussion">
        {review.discussion.isClosed && <small>Closed</small>}
        <strong title={review.discussion.title}>{review.discussion.title}</strong>
      </div>
      {review.repositories.length > 0 && (
        <Select
          label="Repository"
          compact={{ icon: <Icon name="repository" /> }}
          value={repository?.id ?? ""}
          options={review.repositories.map((option) => ({ value: option.id, label: nameRepository(option, review.repositories), description: option.path }))}
          onChange={navigation.chooseRepository}
        />
      )}
    </header>
  );

  if (!navigation.isReady) return (
    <div ref={root} className="review" aria-busy={loading}>
      {header}
      {loading && <p className="first-loading loading-line" role="status">Loading review…</p>}
    </div>
  );

  return (
    <div ref={root} className="review">
      {header}
      {runnerId && implementation?.branch && !isTurn && <LocalSnapshot key={discussionId} discussionId={discussionId}
        runner={runner?.name ?? "Remote runner"} branch={implementation.branch}
        count={preview?.uncommitted?.count} merged={implementation.completion?.status === "merged"}
        disabled={isStopped || !!implementation.completion || review.discussion.isClosed} />}
      {head && !preview && <span className="head">{changes?.branch ?? "no branch"} · {head}</span>}
      {preview && <CompletionBar discussionId={discussionId} head={head} preview={preview} source={source} disabled={isStopped} onSource={navigation.chooseSource} onReport={setReport} onChanged={completion.lookNow} />}
      <span className="report" role="status">
        {isStopped ? "Octave stopped working. Quit and start it again." : report || (draftCount > 0 ? `${draftCount} ${draftCount === 1 ? "comment" : "comments"} in the draft` : "")}
      </span>
      {repository && turns.length > 0 && <TurnScope turns={turns} shownId={shownTurnId} files={changes && changes.files.length + changes.omitted} lines={changes?.lines} onTurn={onTurn} />}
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
      ) : look && files.length === 0 && !shown?.file ? (
        <Message title="No changes">{isTurn ? (turn?.state === "working" ? "This turn has not changed a file yet. This page looks again by itself." : "This turn left all files as they were at its start.") : <>{isResult ? "The files of the destination stay" : "The working tree is"} like {look.changes?.base ? nameBase(look.changes.base) : look.changes?.head ? "HEAD" : "an empty repository"}. This page looks again by itself.</>}</Message>
      ) : (
        <>
          <div className="toolbar">
            <button className="quiet files-button" aria-expanded={navigation.isTreeOpen} onClick={navigation.toggleTree}>
              <Icon name="panel" /> Files{changes && ` · ${changeCount}`}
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
            <span className="progress" role="status" title={isResult || !changes ? undefined : `${viewedCount}/${changeCount} viewed`}>
              {changes && !isResult && <>{viewedCount}/{changeCount}<span> viewed</span></>}
            </span>
          </div>
          <div className={loading ? "workspace loading-line" : "workspace"} aria-busy={loading}>
            {/* Always there, so it can slide in and out, and it keeps its place and its closed folders. */}
            <div ref={treeSlot} className="tree-slot" data-open={navigation.isTreeOpen} style={{ "--tree-width": `${treeWidth.current}px` } as CSSProperties}>
              <div className="tree-pane">
                <FileTree
                  root={navigation.rootFolder}
                  path={path}
                  onOpen={navigation.openFile}
                  stalePath={navigation.stalePath}
                  onViewed={isResult ? undefined : (file, isViewed) => navigation.markViewed(file, isViewed, async () => {
                    const result = await window.octave.review.markViewed(discussionId, repository.id, file.path, file.version, isViewed, shownTurnId).catch(() => undefined);
                    if (result?.status !== "accepted") return setReport("That was not saved. Try again.");
                  })}
                />
                {look?.changes && look.changes.omitted > 0 && <p className="omitted">{look.changes.omitted.toLocaleString("en")} more files are not listed.</p>}
              </div>
              <ResizeHandle
                className="divider"
                label="Resize files"
                width={treeWidth}
                pane={treeSlot}
                property="--tree-width"
                limits={reviewTreeWidths}
                side="left"
                room={() => Math.floor(root.current!.clientWidth * (narrow ? 0.85 : 0.6))}
                save={(next) => window.octave.review.saveTreeWidth(next)}
              />
            </div>
            {loading && (
              <div className="review-loading">
                {path && <strong title={path}>{path}</strong>}
                <p role="status">{look ? "Loading diff…" : "Finding changed files…"}</p>
              </div>
            )}
            {shown && look && (
              <OpenFile
                key={`${shown.key} ${shown.path}`}
                shown={shown}
                view={navigation.view}
                comparedWith={comparedWith}
                problem={look.problem && repositoryProblems[look.problem]}
                outdated={outdated}
                comments={comments.filter((comment) => comment.path === shown.path || (comment.side === "original" && comment.path === shown.file?.oldPath))}
                states={states}
                notes={notes}
                onRefresh={navigation.refresh}
                onSelect={(file, { side, start, end }, excerpt) => {
                  if (isTurn) return setReport("Comments belong to all changes. Choose them above first.");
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
