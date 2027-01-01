import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Icon } from "../controls.tsx";
import { levelsOf, nameOf, type TreeFolder } from "./tree.ts";
import "./file-tree.css";

/** What a row shows beside the name of its file. */
export interface FileRowParts {
  title?: string;
  className?: string | undefined;
  before?: ReactNode;
  after?: ReactNode;
}

interface FileTreeProps<File extends { path: string }> {
  label: string;
  root: TreeFolder<File>;
  /** The file that is shown beside the tree. The folders around it open. */
  path: string | undefined;
  /** Whether folders are open until somebody closes them. Otherwise they are read when they open, so they can be large. */
  startsOpen?: boolean;
  /** This and the functions below stay the same between renders, or every row renders again. */
  describe?: (file: File) => FileRowParts;
  onOpen: (path: string) => void;
  /** Reads an open folder and stays mounted while its content appears. */
  reader?: (path: string, waiting: boolean) => ReactNode;
}

type RowsProps<File extends { path: string }> = Omit<FileTreeProps<File>, "label" | "root"> & {
  folder: TreeFolder<File>;
  depth: number;
  /** Folders that are not as they started. */
  changed: ReadonlySet<string>;
  onToggle: (path: string) => void;
};

/**
 * A folder that is read when it opens can have thousands of files. Each frame takes longer with every row on the page,
 * so its files come in blocks of this many, and a block has no rows until it is near the visible part.
 * Folders have no fixed height, so they follow in batches of this many, one in each frame.
 */
const batch = 200;

export const FileTree = memo(function FileTree<File extends { path: string }>({ label, root, ...props }: FileTreeProps<File>) {
  const { path, startsOpen = false } = props;
  const [changed, setChanged] = useState<ReadonlySet<string>>(new Set());
  const list = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!path) return;
    setChanged((previous) => {
      const around = path.split("/").slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join("/"));
      const next = new Set(previous);
      for (const folder of around) {
        if (startsOpen) next.delete(folder);
        else next.add(folder);
      }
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
  }, [path, startsOpen]);
  const [toggle] = useState(() => (folder: string) => setChanged((previous) => {
    const next = new Set(previous);
    if (!next.delete(folder)) next.add(folder);
    return next;
  }));
  const levels = useMemo(() => levelsOf(root), [root]);
  return (
    <nav ref={list} className="tree" style={{ "--levels": levels } as CSSProperties} aria-label={label}>
      <Rows {...props} folder={root} depth={0} changed={changed} onToggle={toggle} />
    </nav>
  );
}) as <File extends { path: string }>(props: FileTreeProps<File>) => ReactNode;

function Rows<File extends { path: string }>({ folder, depth, changed, onToggle, ...props }: RowsProps<File>) {
  const { path, startsOpen = false, describe, onOpen, reader } = props;
  const { files } = folder;
  const limit = useBatches(startsOpen ? 0 : folder.folders.length);
  const row = (file: File) => <Row key={file.path} file={file} isCurrent={file.path === path} describe={describe} onOpen={onOpen} />;
  const blocks = startsOpen || files.length <= batch ? undefined : Array.from({ length: Math.ceil(files.length / batch) }, (_, index) => files.slice(index * batch, (index + 1) * batch));
  return (
    <ul style={{ "--depth": depth } as CSSProperties}>
      {blocks
        ? blocks.map((block, index) => <Block key={block[0]!.path} count={block.length} isWanted={index === 0 || block.some((file) => file.path === path)}>{() => block.map(row)}</Block>)
        : files.map(row)}
      {folder.folders.slice(0, limit).map((child) => {
        const isOpen = startsOpen !== changed.has(child.path);
        return (
          <li key={child.path + "/"}>
            <button className="folder" data-active={!isOpen && path?.startsWith(child.path + "/")} aria-expanded={isOpen} title={child.path} onClick={() => onToggle(child.path)}>
              <Icon name="down" small />
              <Icon name="folder" small />
              <span>{nameOf(child.path)}</span>
              {child.count !== undefined && <small>{child.count}</small>}
            </button>
            <div className="folder-files" data-deep={depth >= 3} data-open={isOpen} inert={!isOpen}>
              {isOpen && reader?.(child.path, !!child.isUnread)}
              {!child.isUnread && <Rows {...props} folder={child} depth={depth + 1} changed={changed} onToggle={onToggle} />}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Has the height of its rows from the start, and keeps the rows once it had them. */
function Block({ count, isWanted, children }: { count: number; isWanted: boolean; children: () => ReactNode }) {
  const place = useRef<HTMLLIElement>(null);
  const [wasNear, setWasNear] = useState(isWanted);
  if (isWanted && !wasNear) setWasNear(true);
  useEffect(() => {
    if (wasNear) return;
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) setWasNear(true); }, { root: place.current!.closest(".tree"), rootMargin: "1000px 0px" });
    observer.observe(place.current!);
    return () => observer.disconnect();
  }, [wasNear]);
  return <li ref={place} style={{ minHeight: `calc(var(--row) * ${count})` }}>{wasNear && <ul>{children()}</ul>}</li>;
}

/** Everything at once for a count of 0. */
function useBatches(count: number) {
  const [limit, setLimit] = useState(batch);
  const isDone = limit >= count;
  useEffect(() => {
    if (isDone) return;
    const frame = requestAnimationFrame(() => setLimit((current) => current + batch));
    return () => cancelAnimationFrame(frame);
  }, [limit, isDone]);
  return count === 0 ? Infinity : limit;
}

interface RowProps<File> {
  file: File;
  isCurrent: boolean;
  describe: ((file: File) => FileRowParts) | undefined;
  onOpen: (path: string) => void;
}

const Row = memo(function Row<File extends { path: string }>({ file, isCurrent, describe, onOpen }: RowProps<File>) {
  const { path } = file;
  const { title = path, className = "", before, after } = describe?.(file) ?? {};
  return (
    <li className="file-row">
      {before}
      <button className={`file ${className}`} aria-current={isCurrent} title={title} onClick={() => onOpen(path)}>
        <Icon name="file" small />
        <span className="name">{nameOf(path)}</span>
        {after}
      </button>
    </li>
  );
}) as <File extends { path: string }>(props: RowProps<File>) => ReactNode;
