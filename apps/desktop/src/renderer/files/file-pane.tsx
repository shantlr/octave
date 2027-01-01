import { Opal } from "../ui/opal.tsx";
import { filePaneWidths, type FilePanePart, type PathPlace, type SessionFile } from "@octave/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../controls.tsx";
import { FileBody, withoutLine } from "../file-preview.tsx";
import { nameOf } from "../file-tree/tree.ts";
import { useIsNarrow } from "../file-tree/tree-panel.tsx";
import type { ImageTarget } from "../panes.ts";
import { RightPane } from "../right-pane.tsx";
import { FileActions, Video } from "../session-file.tsx";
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
  remote: "This file is on the remote runner, so it can’t be opened on this Mac.",
  outside: "This folder is outside the project. Use Show in Finder to see what is inside.",
};

function OpenPath({ discussionId, target, image, selected, onSelect, onClose, isNarrow, treeWidth, onTreeWidth }: FilePaneProps & { isNarrow: boolean; treeWidth: number; onTreeWidth: (width: number) => Promise<unknown> }) {
  const { path, line } = image?.attachmentId ? { path: target, line: undefined } : withoutLine(target);
  // An image and an attachment can be there without the file that they came from.
  const place = usePlace(discussionId, image ? undefined : path);
  const folder = place && place !== "unknown" && place.status === "found" && place.kind === "folder" ? place : undefined;
  const hasTree = folder?.isOutside === false;
  const inFolder = hasTree ? selected : undefined;

  const file = useMemo<SessionFile>(() => image?.attachmentId
    ? { type: "attachment.load", attachmentId: image.attachmentId, name: path }
    : { type: "review.preview", discussionId, path: folder && inFolder ? `${folder.path}/${inFolder}` : path, ...(image?.entryId && { entryId: image.entryId }) }, [discussionId, path, folder, inFolder, image?.entryId, image?.attachmentId]);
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
    : place && place !== "unknown" && place.status === "remote" ? <p>{explanations.remote}</p>
    : folder?.isOutside ? <p>{explanations.outside}</p>
    : !isFile ? <p>Select a file to read it here.</p>
    : <FileContent key={JSON.stringify(file)} file={file} image={image} line={inFolder === undefined ? line : undefined} />;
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
        <FileActions key={JSON.stringify(file)} file={file} canReveal={isThere} canDownload={isThere && isFile} />
        <button className="quiet" aria-label="Close file preview" title="Close file preview (Esc)" onClick={onClose}><Icon name="close" /></button>
      </header>
      <Opal waiting={!image && !place} label="Loading file" />
      {hasTree
        ? <FolderView discussionId={discussionId} folder={folder!} name={name} selected={inFolder} isTreeOpen={isTreeOpen} isNarrow={isNarrow} treeWidth={treeWidth} onTreeWidth={onTreeWidth} onOpen={openFile}>{content}</FolderView>
        : content}
    </>
  );
}

function FileContent({ file, image, line }: { file: SessionFile; image: ImageTarget | undefined; line: number | undefined }) {
  if (/\.(mp4|m4v|mov|webm|ogv|ogg|mkv)$/i.test(file.type === "attachment.load" ? file.name : file.path)) return <Video file={file} />;
  if (file.type === "attachment.load") return <p>Preview unavailable for this file type.</p>;
  return <FileBody discussionId={file.discussionId} path={file.path} line={line} image={image} />;
}

/** Undefined while somebody looks. An `unknown` place can still have a content. */
function usePlace(discussionId: string, path: string | undefined) {
  const [place, setPlace] = useState<PathPlace | "unknown">();
  useEffect(() => {
    if (path === undefined) return;
    let current = true;
    window.octave.review.locate(discussionId, path).then(
      (found) => { if (current) setPlace(found); },
      () => { if (current) setPlace("unknown"); },
    );
    return () => { current = false; };
  }, [discussionId, path]);
  return place;
}
