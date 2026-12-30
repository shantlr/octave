export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** One level of a tree. A path starts at the root of the tree. */
export interface TreeFolder<File extends { path: string }> {
  path: string;
  files: readonly File[];
  folders: readonly TreeFolder<File>[];
  /** All files in it, also those further down. */
  count?: number;
  /** Nobody has looked into it yet. */
  isUnread?: boolean;
}

/** How many folders lie inside each other at the deepest place. */
export const levelsOf = (folder: TreeFolder<{ path: string }>): number => Math.max(0, ...folder.folders.map((child) => 1 + levelsOf(child)));
