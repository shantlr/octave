import { Opal } from "../ui/opal.tsx";
import { filePaneWidths, type FolderContents, type PathPlace, type RunnerFileProblem } from "@octave/contracts";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FileTree } from "../file-tree/file-tree.tsx";
import type { TreeFolder } from "../file-tree/tree.ts";
import { TreePanel } from "../file-tree/tree-panel.tsx";
import { RunnerProblem } from "./runner-problem.tsx";

type File = { path: string };
type Loaded = Extract<FolderContents, { status: "loaded" }>;
/** One level each, by its path in the folder. The folder itself has an empty one. */
type Levels = ReadonlyMap<string, { files: File[]; folders: string[]; omitted: number }>;

interface FolderViewProps {
  discussionId: string;
  folder: Extract<PathPlace, { status: "found" }>;
  name: string;
  /** Like all paths here, it starts at the folder. */
  selected: string | undefined;
  isTreeOpen: boolean;
  isNarrow: boolean;
  treeWidth: number;
  onTreeWidth: (width: number) => Promise<unknown>;
  onOpen: (path: string) => void;
  /** What stands beside the tree. */
  children: ReactNode;
}

/** A folder of the project with the content of one file. Each folder in it is read when somebody opens it. */
export function FolderView({ discussionId, folder, name, selected, isTreeOpen, isNarrow, treeWidth, onTreeWidth, onOpen, children }: FolderViewProps) {
  const [levels, setLevels] = useState<Levels>(new Map());
  const width = useRef(treeWidth);
  const add = useCallback((path: string, { files, folders, omitted }: Loaded) => {
    const start = path && path + "/";
    setLevels((current) => new Map(current).set(path, { files: files.map((file) => ({ path: start + file })), folders: folders.map((child) => start + child), omitted }));
  }, []);
  const reader = useCallback((path: string, waiting: boolean) => <FolderReader waiting={waiting} discussionId={discussionId} root={folder.path} path={path} onRead={add} />, [discussionId, folder.path, add]);
  const root = useMemo(() => treeOf(levels, ""), [levels]);
  // The rows keep the same function, so none of them renders again.
  const latest = useRef(onOpen);
  useEffect(() => { latest.current = onOpen; });
  const open = useCallback((path: string) => latest.current(path), []);
  const omitted = [...levels.values()].reduce((sum, level) => sum + level.omitted, 0);
  return (
    <div className="folder-view tree-split">
      <TreePanel isOpen={isTreeOpen} width={width} limits={filePaneWidths.tree} isOver={isNarrow} onWidth={onTreeWidth}>
        {reader("", !!root.isUnread)}
        {!root.isUnread && <FileTree label={`Files in ${name}`} root={root} path={selected} onOpen={open} reader={reader} />}
        {omitted > 0 && <p className="omitted">{omitted.toLocaleString("en")} more files are not listed.</p>}
      </TreePanel>
      <div className="folder-content">{children}</div>
    </div>
  );
}

function treeOf(levels: Levels, path: string): TreeFolder<File> {
  const level = levels.get(path);
  if (!level) return { path, files: [], folders: [], isUnread: true };
  return { path, files: level.files, folders: level.folders.map((child) => treeOf(levels, child)) };
}

const problems = {
  missing: "This folder is not there any more.",
  "no-permission": "Octave has no permission to read this folder.",
  "behind-link": "A folder on the way is a link. Octave does not follow links.",
};

/** Reads its folder once it is on the page. */
function FolderReader({ discussionId, root, path, onRead, waiting }: { waiting: boolean; discussionId: string; root: string; path: string; onRead: (path: string, contents: Loaded) => void }) {
  const [problem, setProblem] = useState<string>();
  const [runnerProblem, setRunnerProblem] = useState<RunnerFileProblem>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!waiting) return;
    let current = true;
    setRunnerProblem(undefined);
    window.octave.review.folder(discussionId, path ? `${root}/${path}` : root).then(
      (contents) => {
        if (!current) return;
        if (contents.status === "loaded") onRead(path, contents);
        else if (contents.status === "runner-problem") setRunnerProblem(contents.problem);
        else setProblem(problems[contents.reason]);
      },
      () => { if (current) setProblem("This folder could not be read."); },
    );
    return () => { current = false; };
  }, [discussionId, root, path, onRead, waiting, attempt]);
  return <>
    <Opal waiting={waiting && !problem && !runnerProblem} label="Loading folder" />
    {waiting && (runnerProblem ? <RunnerProblem problem={runnerProblem} onRetry={() => setAttempt((count) => count + 1)} /> : <p className="unread">{problem}</p>)}
  </>;
}
