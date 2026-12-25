import type { ChangedFile } from "@octave/contracts";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../controls.tsx";
import { statuses } from "./review-text.ts";

/** A file with changes, or one that only has comments left. */
export interface TreeFile {
  path: string;
  change: ChangedFile | undefined;
  commentCount: number;
}

export const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** The order of the tree, which is also the order of the arrows: folder by folder. */
export function compareFiles({ path: one }: { path: string }, { path: other }: { path: string }) {
  return folderOf(one).localeCompare(folderOf(other), "en") || nameOf(one).localeCompare(nameOf(other), "en") || (one < other ? -1 : 1);
}

export function FileTree({ files, path, onOpen }: { files: TreeFile[]; path: string | undefined; onOpen: (path: string) => void }) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const list = useRef<HTMLElement>(null);
  const folders = useMemo(() => [...Map.groupBy(files, ({ path }) => folderOf(path))], [files]);
  // With braces: scrollIntoView returns a promise in Chromium, which React would take for the effect's cleanup.
  useLayoutEffect(() => {
    void list.current!.querySelector("[aria-current=true]")?.scrollIntoView({ block: "nearest" });
  }, [path]);

  return (
    <nav ref={list} className="tree" aria-label="Changed files">
      {folders.map(([folder, inFolder]) => {
        const isClosed = closed.has(folder);
        return (
          <section key={folder}>
            {folder !== "" && (
              <button
                className="folder"
                aria-expanded={!isClosed}
                title={folder}
                onClick={() => {
                  const next = new Set(closed);
                  if (!next.delete(folder)) next.add(folder);
                  setClosed(next);
                }}
              >
                <Icon name="down" />
                {/* The end of a long path says more than its start. */}
                <span dir="rtl">
                  <bdi>{folder}</bdi>
                </span>
              </button>
            )}
            <div className="folder-files" data-open={!isClosed}>
              <ul>
                {inFolder.map((file) => (
                  <li key={file.path}>
                    <FileRow file={file} isCurrent={file.path === path} onOpen={onOpen} />
                  </li>
                ))}
              </ul>
            </div>
          </section>
        );
      })}
    </nav>
  );
}

function FileRow({ file: { path, change, commentCount }, isCurrent, onOpen }: { file: TreeFile; isCurrent: boolean; onOpen: (path: string) => void }) {
  const status = change ? statuses[change.status] : { letter: "–", name: "No changes" };
  return (
    <button className={`file ${change?.status === "deleted" ? "deleted" : ""}`} aria-current={isCurrent} title={change?.oldPath ? `${change.oldPath} → ${path}` : path} onClick={() => onOpen(path)}>
      <span className="name">{nameOf(path)}</span>
      {commentCount > 0 && (
        <span className="comment-count" aria-label={`${commentCount} ${commentCount === 1 ? "comment" : "comments"}`}>
          <Icon name="comment" />
          {commentCount}
        </span>
      )}
      {change?.viewed === "yes" && (
        <span className="viewed" role="img" aria-label="Viewed" title="Viewed">
          <Icon name="check" />
        </span>
      )}
      {change?.viewed === "changed" && (
        // Short, because the name of the file needs the place.
        <span className="stale" role="img" aria-label="Changed since viewed" title="Changed since viewed">
          Changed
        </span>
      )}
      <span className="letter" role="img" aria-label={status.name} title={status.name}>
        {status.letter}
      </span>
    </button>
  );
}
