import type { ChangedFile } from "@octave/contracts";
import { useCallback, useLayoutEffect, useRef } from "react";
import { Checkbox, Icon } from "../controls.tsx";
import { FileTree, type FileRowParts } from "../file-tree/file-tree.tsx";
import type { Folder, TreeFile } from "./review-files.ts";
import { statuses } from "./review-text.ts";

interface ChangedFilesProps {
  root: Folder;
  path: string | undefined;
  stalePath: string | undefined;
  onOpen: (path: string) => void;
  onViewed: ((change: ChangedFile, viewed: boolean) => void) | undefined;
}

/** The tree of a review. Its rows say what happened to a file, and whether somebody has seen it. */
export function ChangedFiles(props: ChangedFilesProps) {
  const { root, path, stalePath } = props;
  // A new diff or completion preview need not render thousands of unchanged rows.
  const handlers = useRef(props);
  useLayoutEffect(() => { handlers.current = props; });
  const open = useCallback((next: string) => handlers.current.onOpen(next), []);
  const canView = props.onViewed !== undefined;
  const describe = useCallback((file: TreeFile) => describeChange(file, stalePath, canView ? (change, viewed) => handlers.current.onViewed?.(change, viewed) : undefined), [stalePath, canView]);
  return <FileTree label="Changed files" startsOpen root={root} path={path} describe={describe} onOpen={open} />;
}

function describeChange({ path, change, commentCount }: TreeFile, stalePath: string | undefined, onViewed: ChangedFilesProps["onViewed"]): FileRowParts {
  const viewed = change?.viewed === "yes";
  const status = change ? statuses[change.status] : { letter: "–", name: "No changes" };
  return {
    title: change?.oldPath ? `${change.oldPath} → ${path}` : path,
    className: change?.status === "deleted" ? "deleted" : undefined,
    before: change && onViewed && (
      <Checkbox
        label={`Viewed ${path}`}
        checked={viewed}
        disabled={path === stalePath}
        title={path === stalePath ? "Show the latest version before changing its viewed status" : viewed ? "Mark as unviewed" : "Mark as viewed"}
        onChange={() => onViewed(change, !viewed)}
      />
    ),
    after: (
      <>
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
      </>
    ),
  };
}
