import type { CodeComment, ReviewBase, ReviewFile, ReviewView } from "@octave/contracts";
import { useEffect, useMemo, useState, type ClipboardEvent, type ReactNode } from "react";
import { CodeView, linesOfFile } from "./code-view.tsx";
import { buildRows, countChanges, type LineRange } from "./diff.ts";
import { ImagePreview } from "./image-view.tsx";
import type { Notes } from "./notes.tsx";
import { nameOf } from "./review-files.ts";
import { explainContent, nameBase, notices, repositoryProblems, statuses } from "./review-text.ts";
import type { ShownFile, useCommentStates } from "./use-review.ts";

interface OpenFileProps {
  shown: ShownFile;
  /** What it is compared with, when that is not HEAD. */
  base: ReviewBase | null;
  view: ReviewView;
  problem: string | undefined;
  outdated: "changed" | "gone" | undefined;
  comments: CodeComment[];
  states: ReturnType<typeof useCommentStates>;
  notes: Notes;
  onRefresh: () => Promise<void>;
  onSelect: (file: ReviewFile, range: LineRange, excerpt: string) => Promise<void> | void;
}

const noLines = { original: undefined, current: undefined };

/** The browser would copy the folders and the name as two lines, and leave out folders that have no place. */
function copyPath(event: ClipboardEvent<HTMLElement>) {
  const text = getSelection()?.getRangeAt(0).toString();
  // A selection that goes on below the heading is copied as usual.
  if (!text || !event.currentTarget.textContent.includes(text)) return;
  event.preventDefault();
  event.clipboardData.setData("text/plain", text);
}

export function OpenFile({ shown, base, view, problem, outdated, comments, states, notes, onRefresh, onSelect }: OpenFileProps) {
  const { file, path } = shown;
  const name = nameOf(path);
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
        <strong title={file?.oldPath ? `${file.oldPath} → ${path}` : path} onCopy={copyPath}>
          <span className="folders">
            {file?.oldPath && <span className="old-path">{file.oldPath} → </span>}
            {path.slice(0, -name.length)}
          </span>
          <span className="file-name">{name}</span>
        </strong>
        {file && file.status !== "changed" && <span className="status-name">{statuses[file.status].name}</span>}
        {(file?.current.type === "link" || (file?.current.type === "absent" && file.original.type === "link")) && <span className="status-name">Link</span>}
        {counts && (
          <span className="counts">
            <ins>+{counts.added}</ins> <del>−{counts.removed}</del>
          </span>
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
