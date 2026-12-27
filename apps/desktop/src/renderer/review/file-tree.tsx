import type { ChangedFile } from "@octave/contracts";
import { useLayoutEffect, useRef, useState } from "react";
import { Icon } from "../controls.tsx";
import { statuses } from "./review-text.ts";

/** A file with changes, or one that only has comments left. */
export interface TreeFile {
  path: string;
  change: ChangedFile | undefined;
  commentCount: number;
}

export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

interface Folder {
  path: string;
  files: TreeFile[];
  folders: Folder[];
  count: number;
}

const compare = (a: string, b: string) => a.localeCompare(b, "en") || (a < b ? -1 : a > b ? 1 : 0);

export function buildTree(rows: TreeFile[], path = ""): Folder {
  const files: TreeFile[] = [];
  const children = new Map<string, TreeFile[]>();
  for (const row of rows) {
    const slash = row.path.indexOf("/", path ? path.length + 1 : 0);
    if (slash < 0) files.push(row);
    else {
      const folder = row.path.slice(0, slash);
      const group = children.get(folder);
      if (group) group.push(row);
      else children.set(folder, [row]);
    }
  }
  files.sort((a, b) => compare(nameOf(a.path), nameOf(b.path)));
  const folders = [...children.keys()].sort(compare).map((child) => buildTree(children.get(child)!, child));
  return { path, files, folders, count: rows.length };
}

/** Navigation visits direct files first, then each subtree, including collapsed folders. */
export function treeOrder(folder: Folder): TreeFile[] {
  return folder.files.concat(folder.folders.flatMap(treeOrder));
}

interface Actions {
  stalePath: string | undefined;
  onOpen: (path: string) => void;
  onViewed: ((change: ChangedFile, viewed: boolean) => void) | undefined;
}

export function FileTree({ root, path, ...actions }: Actions & { root: Folder; path: string | undefined }) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const list = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!path) return;
    setClosed((previous) => {
      const next = new Set([...previous].filter((folder) => !path.startsWith(folder + "/")));
      return next.size === previous.size ? previous : next;
    });
    let cancelled = false;
    const frame = requestAnimationFrame(async () => {
      const row = list.current?.querySelector("[aria-current=true]");
      // Wait until expanding ancestors no longer clip the selected file.
      for (let parent = row?.parentElement; parent && parent !== list.current; parent = parent.parentElement) {
        if (parent.matches(".folder-files")) await Promise.allSettled(parent.getAnimations().map((animation) => animation.finished));
      }
      if (!cancelled) row?.scrollIntoView({ block: "nearest" });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [path]);

  function contents(folder: Folder) {
    return (
      <ul>
        {folder.files.map((file) => (
          <li key={file.path} className="file-row">
            <FileRow file={file} isCurrent={file.path === path} {...actions} />
          </li>
        ))}
        {folder.folders.map((child) => {
          const isClosed = closed.has(child.path);
          return (
            <li key={child.path + "/"}>
              <button
                className="folder"
                aria-expanded={!isClosed}
                title={child.path}
                onClick={() => {
                  const next = new Set(closed);
                  if (!next.delete(child.path)) next.add(child.path);
                  setClosed(next);
                }}
              >
                <Icon name="down" />
                <span>{nameOf(child.path)}</span>
                <small>{child.count}</small>
              </button>
              <div className="folder-files" data-open={!isClosed} inert={isClosed}>
                {contents(child)}
              </div>
            </li>
          );
        })}
      </ul>
    );
  }

  return <nav ref={list} className="tree" aria-label="Changed files">{contents(root)}</nav>;
}

function FileRow({ file: { path, change, commentCount }, isCurrent, stalePath, onOpen, onViewed }: Actions & { file: TreeFile; isCurrent: boolean }) {
  const viewed = change?.viewed === "yes";
  const status = change ? statuses[change.status] : { letter: "–", name: "No changes" };
  return (
    <>
      {change && onViewed && (
        <button
          role="checkbox"
          className="view-toggle"
          aria-label={`Viewed ${path}`}
          aria-checked={viewed}
          disabled={path === stalePath}
          title={path === stalePath ? "Show the latest version before changing its viewed status" : viewed ? "Mark as unviewed" : "Mark as viewed"}
          onClick={() => onViewed(change, !viewed)}
        >
          <span>{viewed && <Icon name="check" />}</span>
        </button>
      )}
      <button className={`file ${change?.status === "deleted" ? "deleted" : ""}`} aria-current={isCurrent} title={change?.oldPath ? `${change.oldPath} → ${path}` : path} onClick={() => onOpen(path)}>
        <Icon name="file" />
        <span className="name">{nameOf(path)}</span>
        {commentCount > 0 && (
          <span className="comment-count" aria-label={`${commentCount} ${commentCount === 1 ? "comment" : "comments"}`}>
            <Icon name="comment" />
            {commentCount}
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
    </>
  );
}
