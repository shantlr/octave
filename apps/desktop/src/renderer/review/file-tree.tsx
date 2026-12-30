import type { ChangedFile } from "@octave/contracts";
import { memo, useCallback, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Checkbox, Icon } from "../controls.tsx";
import { statuses } from "./review-text.ts";
import { levelsOf, nameOf, type Folder, type TreeFile } from "./review-files.ts";

interface Actions {
  stalePath: string | undefined;
  onOpen: (path: string) => void;
  onViewed: ((change: ChangedFile, viewed: boolean) => void) | undefined;
}

type TreeProps = Actions & { root: Folder; path: string | undefined };

// A new diff or completion preview need not render thousands of unchanged rows.
export function FileTree(props: TreeProps) {
  const handlers = useRef(props);
  useLayoutEffect(() => { handlers.current = props; });
  const open = useCallback((path: string) => handlers.current.onOpen(path), []);
  const view = useCallback((file: ChangedFile, viewed: boolean) => handlers.current.onViewed?.(file, viewed), []);
  return <Rows {...props} onOpen={open} onViewed={props.onViewed && view} />;
}

const Rows = memo(function Rows({ root, path, ...actions }: TreeProps) {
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

  function contents(folder: Folder, depth = 0) {
    return (
      <ul style={{ "--depth": depth } as CSSProperties}>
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
                data-active={isClosed && path?.startsWith(child.path + "/")}
                aria-expanded={!isClosed}
                title={child.path}
                onClick={() => {
                  const next = new Set(closed);
                  if (!next.delete(child.path)) next.add(child.path);
                  setClosed(next);
                }}
              >
                <Icon name="down" small />
                <Icon name="folder" small />
                <span>{nameOf(child.path)}</span>
                <small>{child.count}</small>
              </button>
              <div className="folder-files" data-deep={depth >= 3} data-open={!isClosed} inert={isClosed}>
                {contents(child, depth + 1)}
              </div>
            </li>
          );
        })}
      </ul>
    );
  }

  return <nav ref={list} className="tree" style={{ "--levels": levelsOf(root) } as CSSProperties} aria-label="Changed files">{contents(root)}</nav>;
});

function FileRow({ file: { path, change, commentCount }, isCurrent, stalePath, onOpen, onViewed }: Actions & { file: TreeFile; isCurrent: boolean }) {
  const viewed = change?.viewed === "yes";
  const status = change ? statuses[change.status] : { letter: "–", name: "No changes" };
  return (
    <>
      {change && onViewed && (
        <Checkbox
          label={`Viewed ${path}`}
          checked={viewed}
          disabled={path === stalePath}
          title={path === stalePath ? "Show the latest version before changing its viewed status" : viewed ? "Mark as unviewed" : "Mark as viewed"}
          onChange={() => onViewed(change, !viewed)}
        />
      )}
      <button className={`file ${change?.status === "deleted" ? "deleted" : ""}`} aria-current={isCurrent} title={change?.oldPath ? `${change.oldPath} → ${path}` : path} onClick={() => onOpen(path)}>
        <Icon name="file" small />
        <span className="name">{nameOf(path)}</span>
        {commentCount > 0 && (
          <span className="comment-count" aria-label={`${commentCount} ${commentCount === 1 ? "comment" : "comments"}`}>
            <Icon name="comment" small />
            {commentCount}
          </span>
        )}
        {change?.viewed === "changed" && (
          // Short, because the name of the file needs the place.
          <span className="stale" role="img" aria-label="Changed since viewed" title="Changed since viewed">
            Changed
          </span>
        )}
        <span className="letter" data-status={change?.status} role="img" aria-label={status.name} title={status.name}>
          {status.letter}
        </span>
      </button>
    </>
  );
}
