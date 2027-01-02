import { Opal } from "../ui/opal.tsx";
import { filePaneWidths, type FilePanePart, type PathPlace, type SessionFile } from "@octave/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../controls.tsx";
import { FileBody, withoutLine } from "../file-preview.tsx";
import { RunnerProblem } from "./runner-problem.tsx";
import { nameOf } from "../file-tree/tree.ts";
import { useIsNarrow } from "../file-tree/tree-panel.tsx";
import type { ImageTarget } from "../panes.ts";
import { RightPane } from "../right-pane.tsx";
import { DownloadProblem, FileActions, Video } from "../session-file.tsx";
import { describeRunner } from "../runner-place.ts";
import { useWorkspaceStore } from "../workspace.ts";
import { FolderView } from "./folder-view.tsx";
import "./file-pane.css";

/** At this width, the tree of a folder lies over the file. file-pane.css has it too. */
const narrowest = 440;

interface FilePaneProps {
  discussionId: string;
  target: string;
  image: ImageTarget | undefined;
  /** The file that was picked in the folder of the target. Its path starts there. */
  selected: string | undefined;
  onSelect: (path: string | undefined) => void;
  onClose: () => void;
}

export function FilePane(props: FilePaneProps) {
  const widths = useWorkspaceStore((state) => state.workspace?.filePaneWidths);
  const dispatch = useWorkspaceStore((state) => state.dispatch);
  const saveWidth = useCallback((part: FilePanePart, width: number) => {
    // The pane starts anew each time, and the next one begins with this width.
    dispatch({ type: "file-pane-resized", part, width });
    return window.octave.saveFilePaneWidth(part, width);
  }, [dispatch]);
  const pane = useRef<HTMLElement>(null);
  const isNarrow = useIsNarrow(pane, narrowest);
  return (
    <RightPane ref={pane} className="reference-pane" label="File preview" resizeLabel="Resize file preview" initialWidth={widths?.pane ?? Math.round(window.innerWidth * 0.44)} limits={filePaneWidths.pane} onWidth={(width) => saveWidth("pane", width)} onClose={props.onClose}>
      {isNarrow !== undefined && <OpenPath key={JSON.stringify([props.discussionId, props.target, props.image])} {...props} isNarrow={isNarrow} treeWidth={widths?.tree ?? filePaneWidths.tree.initial} onTreeWidth={(width) => saveWidth("tree", width)} />}
    </RightPane>
  );
}

/** What the pane says instead of a content. */
const explanations = {
  outside: "This folder is outside the project. Use Show in Finder to see what is inside.",
};

function OpenPath({ discussionId, target, image, selected, onSelect, onClose, isNarrow, treeWidth, onTreeWidth }: FilePaneProps & { isNarrow: boolean; treeWidth: number; onTreeWidth: (width: number) => Promise<unknown> }) {
  const { path, line } = image?.attachmentId ? { path: target, line: undefined } : withoutLine(target);
  // An image and an attachment can be there without the file that they came from.
  const [place, lookAgain] = usePlace(discussionId, image ? undefined : path);
  const runner = useWorkspaceStore((state) => {
    const discussion = state.workspace?.discussions.find(({ id }) => id === discussionId);
    return discussion && describeRunner(discussion, [], state.workspace?.runners);
  });
  const isOnRunner = runner !== undefined && !image?.attachmentId;
  const folder = place && place !== "unknown" && place.status === "found" && place.kind === "folder" ? place : undefined;
  const hasTree = folder?.isOutside === false;
  const inFolder = hasTree ? selected : undefined;
  // From here on the runner gets the full path, so the content and the copy are of the file that was found.
  const found = isOnRunner && place && place !== "unknown" && place.status === "found" ? place.path : undefined;

  const file = useMemo<SessionFile>(() => image?.attachmentId
    ? { type: "attachment.load", attachmentId: image.attachmentId, name: path }
    : { type: "review.preview", discussionId, path: folder && inFolder ? `${folder.path}/${inFolder}` : found ?? path, ...(image && { image: "open" }), ...(image?.entryId && { entryId: image.entryId }) }, [discussionId, path, found, folder, inFolder, image]);
  const [isFromDisk, setIsFromDisk] = useState(false);
  const original: SessionFile = isFromDisk && file.type === "review.preview" && file.image ? { ...file, image: "retry" } : file;
  const isThere = image !== undefined || place === "unknown" || place?.status === "found";
  const isFile = folder === undefined || inFolder !== undefined;

  const filesButton = useRef<HTMLButtonElement>(null);
  const [isTreeOpen, setIsTreeOpen] = useState(true);
  // Without a file, the tree is all there is. Beside one, it makes room in a narrow pane.
  useEffect(() => setIsTreeOpen(!isNarrow || inFolder === undefined), [isNarrow]);
  const openFile = (next: string) => {
    onSelect(next);
    if (!isNarrow) return;
    setIsTreeOpen(false);
    filesButton.current?.focus();
  };

  const shown = place && place !== "unknown" && place.status === "found" ? place.shown : path;
  const name = nameOf(shown.replace(/(?<=.)\/$/, ""));
  const content = !image && !place ? null
    : place && place !== "unknown" && place.status === "runner-problem" ? <RunnerProblem problem={place.problem} onRetry={lookAgain} />
    : folder?.isOutside ? <p>{explanations.outside}</p>
    : !isFile ? <p>Select a file to read it here.</p>
    : <FileContent key={JSON.stringify(file)} file={file} image={image} line={inFolder === undefined ? line : undefined} isOnRunner={isOnRunner} onFromDisk={setIsFromDisk} />;
  return (
    <>
      <header>
        {hasTree && (
          <button ref={filesButton} type="button" className="download files" aria-label="Files" title="Show or hide the file tree" aria-expanded={isTreeOpen} onClick={() => setIsTreeOpen(!isTreeOpen)}>
            <Icon name="panel" />
          </button>
        )}
        {inFolder !== undefined && <button type="button" className="parent" title={`Select the folder ${shown}`} onClick={() => onSelect(undefined)}>{name}/</button>}
        <strong title={inFolder === undefined ? shown : `${shown}/${inFolder}`}><bdi>{inFolder ?? `${name}${folder ? "/" : ""}`}</bdi></strong>
        {isOnRunner && <span className="on-runner" role="img" aria-label={runner} title={runner}><Icon name="runner" small /></span>}
        <FileActions key={JSON.stringify(file)} file={original} canReveal={isThere && !isOnRunner} canDownload={isThere && isFile} isOnRunner={isOnRunner} />
        <button className="quiet" aria-label="Close file preview" title="Close file preview (Esc)" onClick={onClose}><Icon name="close" /></button>
      </header>
      {isOnRunner && isFile && <DownloadProblem file={original} />}
      <Opal waiting={!image && !place} label="Loading file" />
      {hasTree
        ? <FolderView discussionId={discussionId} folder={folder!} name={name} selected={inFolder} isTreeOpen={isTreeOpen} isNarrow={isNarrow} treeWidth={treeWidth} onTreeWidth={onTreeWidth} onOpen={openFile}>{content}</FolderView>
        : content}
    </>
  );
}

function FileContent({ file, image, line, isOnRunner, onFromDisk }: { file: SessionFile; image: ImageTarget | undefined; line: number | undefined; isOnRunner: boolean; onFromDisk: (isFromDisk: boolean) => void }) {
  if (/\.(mp4|m4v|mov|webm|ogv|ogg|mkv)$/i.test(file.type === "attachment.load" ? file.name : file.path)) return <Video file={file} isOnRunner={isOnRunner} />;
  if (file.type === "attachment.load") return <p>Preview unavailable for this file type.</p>;
  return <FileBody discussionId={file.discussionId} path={file.path} line={line} image={image} onFromDisk={onFromDisk} />;
}

/** Undefined while somebody looks. An `unknown` place can still have a content. The function looks once more. */
function usePlace(discussionId: string, path: string | undefined) {
  const [place, setPlace] = useState<PathPlace | "unknown">();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (path === undefined) return;
    let current = true;
    setPlace(undefined);
    window.octave.review.locate(discussionId, path, true).then(
      (found) => { if (current) setPlace(found); },
      () => { if (current) setPlace("unknown"); },
    );
    return () => { current = false; };
  }, [discussionId, path, attempt]);
  return [place, () => setAttempt((count) => count + 1)] as const;
}
