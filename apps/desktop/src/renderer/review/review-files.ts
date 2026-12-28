import type { ChangedFile, CodeComment } from "@octave/contracts";

/** A file with changes, or one that only has comments left. */
export interface TreeFile {
  path: string;
  change: ChangedFile | undefined;
  commentCount: number;
}

export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

export interface Folder {
  path: string;
  files: TreeFile[];
  folders: Folder[];
  count: number;
}

const compare = (a: string, b: string) => a.localeCompare(b, "en") || (a < b ? -1 : a > b ? 1 : 0);

function buildTree(rows: TreeFile[], path = ""): Folder {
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

/** How many folders lie inside each other at the deepest place. */
export const levelsOf = (folder: Folder): number => Math.max(0, ...folder.folders.map((child) => 1 + levelsOf(child)));

/** Navigation visits direct files first, then each subtree, including collapsed folders. */
function treeOrder(folder: Folder): TreeFile[] {
  return folder.files.concat(folder.folders.flatMap(treeOrder));
}

/** Tree counts and jumps from the discussion must agree on the row for a renamed file. */
export function reviewFiles(changes: readonly ChangedFile[], comments: readonly Pick<CodeComment, "side" | "path">[]) {
  const renamed = new Map<string, string>();
  const rows = new Map<string, TreeFile>();
  for (const change of changes) {
    if (change.oldPath !== null) renamed.set(change.oldPath, change.path);
    rows.set(change.path, { path: change.path, change, commentCount: 0 });
  }
  const pathFor = ({ path, side }: Pick<CodeComment, "side" | "path">) => side === "original" ? renamed.get(path) ?? path : path;
  for (const comment of comments) {
    const path = pathFor(comment);
    const row = rows.get(path);
    if (row) row.commentCount++;
    else rows.set(path, { path, change: undefined, commentCount: 1 });
  }
  const rootFolder = buildTree([...rows.values()]);
  return { rootFolder, files: treeOrder(rootFolder), pathFor };
}
