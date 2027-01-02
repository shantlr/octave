import { Opal } from "./ui/opal.tsx";
import { useShallow } from "zustand/react/shallow";
import { useWorkspaceStore } from "./workspace.ts";
import { entriesOf } from "./conversation/selectors.ts";
import type { ImageTarget } from "./panes.ts";
import { maxImageBytes, maxOpenedImageBytes, runnerFileProblems, type ImageRequest, type ReviewResults } from "@octave/contracts";
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PathTips, usePathTip } from "./files/path-tip.tsx";
import { RunnerProblem } from "./files/runner-problem.tsx";
import { ImageGroup, ImageMembers, nameOf } from "./image-group.tsx";
import { addressOf } from "./review/image-view.tsx";
import { explainContent } from "./review/review-text.ts";
import { useSlow } from "./use-slow.ts";

export const ImageEntry = createContext<string | undefined>(undefined);
/** Whether the reply can still create the images that it mentions. */
export const IsGrowing = createContext(false);
/** Without `open`, there is no pane for files. Images still show, and the names of other files are only text. */
export const Files = createContext<{ discussionId: string; open?: (target: string, image?: ImageTarget) => void } | null>(null);
export function MessageColumn({ discussionId, open, children }: { discussionId: string; open: (target: string, image?: ImageTarget) => void; children: ReactNode }) {
  return <Files value={{ discussionId, open }}><PathTips discussionId={discussionId}><div className="column">{children}</div></PathTips></Files>;
}

const location = /(?:#L|:)(\d+)(?:C\d+|:\d+|[-–]L?\d+)?$/i;
const isImage = /\.(?:png|jpe?g|gif|webp|avif|ico|bmp|svg)$/i;

/** A path as an agent wrote it, and the line that it points to. */
export function withoutLine(target: string) {
  const line = location.exec(target)?.[1];
  return { path: target.replace(location, ""), line: line === undefined ? undefined : Number(line) };
}

export function localTarget(href: string) {
  try {
    const target = decodeURIComponent(href.replace(/^sandbox:(?=\/)/, "").replace(/^file:\/\/(?=\/)/, ""));
    if (/^(?:[a-z][\w+.-]*:|\/\/|#)/i.test(target.replace(location, "")) || /[\0\n\r]/.test(target)) return;
    if (target.replace(location, "").trim()) return target;
  } catch {
    // Malformed escapes are ordinary text.
  }
}

type Preview = ReviewResults["review.preview"];
type Image = Extract<Preview, { type: "image" }>;
const loaded = new EventTarget();

let lastLoad = Promise.resolve();
/** A load that was cancelled still takes memory until it ends, so the next one waits for that. */
function afterLast(isWanted: () => boolean, load: () => Promise<Preview>) {
  const next = lastLoad.then(() => (isWanted() ? load() : undefined));
  lastLoad = next.then(() => {}, () => {});
  return next;
}

/** Loads nothing without an attempt. */
function useFile(discussionId: string, path: string, entryId: string | undefined, image: ImageRequest | undefined, attempt: number | undefined, version?: string) {
  const [content, setContent] = useState<Preview>();
  useEffect(() => {
    let current = true;
    setContent(undefined);
    if (attempt === undefined) return;
    const key = JSON.stringify([discussionId, entryId, path]);
    const receive = (event: Event) => {
      current = false;
      setContent((event as CustomEvent<Image>).detail);
    };
    const isInReply = image === "inline" || image === "seen";
    if (isInReply) loaded.addEventListener(key, receive);
    const load = () => window.octave.review.preview(discussionId, path, entryId, image, version);
    void (image === "once" ? afterLast(() => current, load) : load()).then(
      (result) => {
        if (!current || !result) return;
        setContent(result);
        // A larger one is only for the person who opened it.
        if (image && !isInReply && result.type === "image" && result.bytes <= maxImageBytes) loaded.dispatchEvent(new CustomEvent(key, { detail: result }));
      },
      () => { if (current) setContent({ type: "unavailable", reason: "changing" }); },
    );
    return () => {
      current = false;
      loaded.removeEventListener(key, receive);
    };
  }, [discussionId, path, entryId, image, attempt, version]);
  return content;
}

export function FileLink({ target, children, image = false }: { target: string; children: ReactNode; image?: boolean }) {
  const files = useContext(Files);
  if (!files) return children;
  const { path, line } = withoutLine(target);
  const { open } = files;
  if (image || isImage.test(path)) return <Thumbnail key={path} discussionId={files.discussionId} path={path}>{children}</Thumbnail>;
  if (!open) return children;
  return <PathButton path={path} line={line} onOpen={() => open(target)}>{children}</PathButton>;
}

function PathButton({ path, line, onOpen, children }: { path: string; line?: number | undefined; onOpen: () => void; children: ReactNode }) {
  return <button className="file-link" {...usePathTip(path, line)} onClick={onOpen}>{children}</button>;
}

/** Tells the text around it that some of its parts were drawn again. */
export const Redrawn = createContext(() => {});

/** Code with spaces is more often a command than a path, so it only becomes a link when something is there. */
export function PossibleFileLink({ target, children }: { target: string; children: ReactNode }) {
  const discussionId = useContext(Files)?.discussionId;
  const isGrowing = useContext(IsGrowing);
  const onRedrawn = useContext(Redrawn);
  const [isThere, setIsThere] = useState(false);
  const { path } = withoutLine(target);
  // An agent can name a file before it creates it, so the end of the reply is the time to look once more.
  useEffect(() => {
    if (discussionId === undefined || isThere) return;
    let current = true;
    window.octave.review.locate(discussionId, path).then(({ status }) => { if (current && (status === "found" || status === "ambiguous")) setIsThere(true); }, () => {});
    return () => { current = false; };
  }, [discussionId, path, isGrowing, isThere]);
  useEffect(() => { if (isThere) onRedrawn(); }, [isThere, onRedrawn]);
  return isThere ? <FileLink target={target}>{children}</FileLink> : children;
}

function Thumbnail({ discussionId, path, children }: { discussionId: string; path: string; children: ReactNode }) {
  const files = useContext(Files)!;
  const entryId = useContext(ImageEntry);
  const isGrowing = useContext(IsGrowing);
  const [mayAppear, setMayAppear] = useState(isGrowing);
  const [attempt, setAttempt] = useState(0);
  // A runner is only asked for what is on the screen.
  const [isSeen, setIsSeen] = useState(false);
  const content = useFile(discussionId, path, entryId, isSeen ? "seen" : "inline", attempt);
  const isOnRunner = content?.type === "remote";
  const row = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!isOnRunner) return;
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) setIsSeen(true); });
    observer.observe(row.current!);
    return () => observer.disconnect();
  }, [isOnRunner]);
  // An agent can name an image before it creates it. The end of the reply is the time to look once more.
  useEffect(() => {
    if (isGrowing || !mayAppear || !content) return;
    setMayAppear(false);
    if (content.type !== "image") setAttempt(1);
  }, [isGrowing, mayAppear, content]);
  const { open } = files;
  const label = <>{children} <small>(image unavailable)</small></>;
  const fallback = open ? <PathButton path={path} onOpen={() => open(path, { entryId })}>{label}</PathButton> : <span>{label}</span>;
  return <span ref={row} className="opal-row">
    <Opal waiting={!content} label="Loading image" />
    {!content || isOnRunner ? children : content.type === "image" ? <Picture discussionId={discussionId} entryId={entryId} path={path} image={content} isImageRequest fallback={fallback} /> : fallback}
  </span>;
}

interface PictureProps {
  discussionId: string;
  entryId: string | undefined;
  path: string;
  image: Image;
  /** It was asked for as an image, so a saved or synchronized one counts. A copy of it has to come from the same place. */
  isImageRequest: boolean;
  fallback: ReactNode;
}

/** The page would hold the text of a large image several times, and work with all of it. So it gets a short address instead. */
function useAddress(image: Image, path: string) {
  const isLarge = image.bytes > maxImageBytes;
  const text = useMemo(() => (isLarge ? undefined : addressOf(image, path)), [image, path, isLarge]);
  const [short, setShort] = useState<{ image: Image; address: string }>();
  useLayoutEffect(() => {
    if (!isLarge) return;
    const address = URL.createObjectURL(new Blob([Uint8Array.fromBase64(image.data)], { type: image.mediaType }));
    setShort({ image, address });
    return () => {
      URL.revokeObjectURL(address);
      setShort(undefined);
    };
  }, [image, isLarge]);
  return isLarge ? (short?.image === image ? short.address : undefined) : text;
}

/** Outside of a turn, such as in the file pane, the preview has only this picture. */
function Picture(props: PictureProps) {
  const isGrouped = useContext(ImageMembers) !== null;
  return isGrouped ? <GroupedPicture {...props} /> : <ImageGroup><GroupedPicture {...props} /></ImageGroup>;
}

function GroupedPicture({ discussionId, entryId, path, image, isImageRequest, fallback }: PictureProps) {
  const members = useContext(ImageMembers)!;
  const button = useRef<HTMLButtonElement>(null);
  const address = useAddress(image, path);
  const [broken, setBroken] = useState<Image>();
  const [drawn, setDrawn] = useState<Image>();
  const name = nameOf(path);
  const tip = usePathTip(path);
  const member = useMemo(() => address === undefined ? undefined : ({ path, address, file: { type: "review.preview" as const, discussionId, path, ...(isImageRequest && { image: image.bytes > maxImageBytes ? "retry" as const : "open" as const }), ...(entryId && { entryId }) } }), [path, address, discussionId, entryId, image, isImageRequest]);
  // Only once it was drawn, because a damaged file also arrives as an image.
  const isDrawn = drawn === image;
  useEffect(() => (isDrawn && member ? members.join(button.current!, member) : undefined), [members, member, isDrawn]);
  if (broken === image) return fallback;
  if (!member) return null;
  return (
    <button ref={button} className="file-thumbnail" {...tip} onClick={() => members.open(member)} aria-label={`Enlarge ${name}`}>
      <img src={address} alt={name} onLoad={() => setDrawn(image)} onError={() => setBroken(image)} />
    </button>
  );
}

/** Refresh after a turn finishes, keeping earlier pictures mounted during the next turn. */
export function useGeneratedImages(discussionId: string, lastFinished: string | undefined) {
  const [images, setImages] = useState<ReviewResults["review.generated"]>([]);
  useEffect(() => {
    if (!lastFinished) return;
    let current = true;
    void window.octave.review.generated(discussionId).then((files) => { if (current) setImages(files); }).catch(() => {});
    return () => { current = false; };
  }, [discussionId, lastFinished]);
  const visible = useWorkspaceStore(useShallow(state => {
    if (!images.length) return images;
    const messages = entriesOf(discussionId)(state).filter(entry => entry.role === "agent");
    return images.filter(({ path, runId }) => !messages.some(entry => (runId === null || entry.runId === runId) && entry.text.includes(path)));
  }));
  return useMemo(() => {
    const groups = new Map<string | null, string[]>();
    for (const { path, runId } of visible) {
      const paths = groups.get(runId) ?? [];
      paths.push(path);
      groups.set(runId, paths);
    }
    return groups;
  }, [visible]);
}

export function GeneratedImages({ paths, unassigned = false }: { paths: string[] | undefined; unassigned?: boolean }) {
  if (!paths?.length) return null;
  return (
    <section className="generated-images" aria-label="Generated images">
      {unassigned && <h2>Earlier images from this discussion</h2>}
      {paths.map((path) => <FileLink key={path} target={path}>Generated image</FileLink>)}
    </section>
  );
}

interface ImageLoad {
  image: ImageRequest | undefined;
  version?: string;
  attempt: number;
}

interface FileBodyProps {
  discussionId: string;
  path: string;
  line: number | undefined;
  image: ImageTarget | undefined;
  /** Whether this is about the file itself, and not about an image that was saved with the message. */
  onFromDisk: (isFromDisk: boolean) => void;
}

/** The content of a file in the pane beside the discussion. */
export function FileBody({ discussionId, path, line = 0, image, onFromDisk }: FileBodyProps) {
  // Undefined after Cancel.
  const [load, setLoad] = useState<ImageLoad | undefined>({ image: image && "open", attempt: 0 });
  // What a button was pressed in. It stays until the answer takes a moment, and comes back after Cancel.
  const [before, setBefore] = useState<Preview>();
  const loadedContent = useFile(discussionId, path, image?.entryId, load?.image, load?.attempt, load?.version);
  const content = load ? loadedContent : before;
  const isSlow = useSlow(!content);
  const mark = useRef<HTMLElement>(null);
  useEffect(() => { mark.current?.scrollIntoView({ block: "center" }); }, [content]);
  useEffect(() => {
    if (content) onFromDisk(content.type === "oversized" || content.type === "large" || (content.type === "image" && content.bytes > maxImageBytes));
  }, [content, onFromDisk]);
  const label = !image && !before ? "Loading file" : before?.type === "oversized" && load?.image === "retry" ? "Checking file size" : "Loading image";
  return <>
    <Opal waiting={!content} label={label} />
    {content ? render(content) : before && (isSlow ? (
      <div className="image-failure">
        <div>{label}…</div>
        <button className="outline" onClick={() => setLoad(undefined)}>Cancel</button>
      </div>
    ) : <ImageFailure path={path} content={before} />)}
  </>;

  /** Without a version, the usual limit applies. */
  function start(from: Preview, version?: string) {
    // A damaged image would keep its bytes in memory.
    setBefore(from.type === "image" ? { type: "binary", bytes: from.bytes } : from);
    setLoad({ image: version === undefined ? "retry" : "once", attempt: (load?.attempt ?? 0) + 1, ...(version !== undefined && { version }) });
  }

  function render(content: Preview) {
    if (image || before || content.type === "image" || content.type === "oversized") {
      const failure = <ImageFailure path={path} content={content} onStart={(version) => start(content, version)} />;
      return content.type === "image" ? <Picture discussionId={discussionId} entryId={image?.entryId} path={path} image={content} isImageRequest={image !== undefined} fallback={failure} /> : failure;
    }
    if (content.type === "ambiguous" || content.type === "temporary-missing") return <p>{imageProblem(content)}</p>;
    if (content.type === "runner-problem") return <RunnerProblem problem={content.problem} onRetry={() => setLoad({ image: undefined, attempt: (load?.attempt ?? 0) + 1 })} />;
    if (content.type !== "text" && content.type !== "link") return <p>{(content.type !== "remote" && explainContent(content)) || "File not found in this discussion."}</p>;
    const lines = content.text.split("\n");
    if (!(line > 0 && line <= lines.length)) return <pre>{content.text || "Empty file"}</pre>;
    const above = line > 1 ? lines.slice(0, line - 1).join("\n") + "\n" : "";
    const after = line < lines.length ? "\n" + lines.slice(line).join("\n") : "";
    return <pre>{above}<mark ref={mark}>{lines[line - 1] || " "}</mark>{after}</pre>;
  }
}

/** Without `onStart`, its buttons wait for an answer. */
function ImageFailure({ path, content, onStart }: { path: string; content: Preview; onStart?: (version?: string) => void }) {
  const retry = <button className="outline" disabled={!onStart} onClick={() => onStart!()}>Retry</button>;
  return (
    <div className="image-failure">
      <code>{path}</code>
      <div role="alert">
        {imageProblem(content)}
        {content.type === "oversized" && <small>Opening it once may use a lot of memory.</small>}
      </div>
      {content.type === "oversized" ? (
        <div className="choices">
          <button className="primary" disabled={!onStart} onClick={() => onStart!(content.version)}>Preview anyway</button>
          {retry}
        </div>
      ) : retry}
    </div>
  );
}

const mebibyte = 1024 * 1024;
/** Rounded up, so that an image above the limit never seems to have exactly its size. */
const sizeOf = (bytes: number) => `${Math.ceil(bytes / mebibyte * 10) / 10} MB`;

function imageProblem(content: Preview) {
  switch (content.type) {
    case "ambiguous": return "Several repositories have this file. Include the repository name in the path.";
    case "runner-problem": return runnerFileProblems[content.problem];
    case "temporary-missing": return "This temporary image may have been removed automatically. Try generating it again.";
    case "absent": return "The image could not be found at this path.";
    case "oversized": return `This image is ${sizeOf(content.bytes)}. The preview limit is ${sizeOf(maxOpenedImageBytes)}.`;
    case "large": return `This image is ${sizeOf(content.bytes)}, which is more than Octave can preview.`;
    case "unavailable":
      if (content.reason === "no-permission") return "Octave doesn’t have permission to read this image. Allow access and retry.";
      if (content.reason === "changing") return "The image changed or could not be read. Try again.";
      return "Octave can’t preview images from this restricted location.";
    case "link": return "Octave can’t preview images from this restricted location.";
    default: return "The image is invalid or its format is unsupported.";
  }
}
