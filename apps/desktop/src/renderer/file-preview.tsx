import { Opal } from "./ui/opal.tsx";
import { useShallow } from "zustand/react/shallow";
import { useWorkspaceStore } from "./workspace.ts";
import { entriesOf } from "./conversation/selectors.ts";
import type { ImageTarget } from "./panes.ts";
import { maxImageBytes, runnerFileProblems, type ImageRequest, type ReviewResults } from "@octave/contracts";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PathTips, usePathTip } from "./files/path-tip.tsx";
import { RunnerProblem } from "./files/runner-problem.tsx";
import { ImageGroup, ImageMembers, nameOf } from "./image-group.tsx";
import { addressOf } from "./review/image-view.tsx";
import { explainContent } from "./review/review-text.ts";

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

function useFile(discussionId: string, path: string, entryId?: string, image?: ImageRequest, attempt = 0) {
  const [content, setContent] = useState<Preview>();
  useEffect(() => {
    let current = true;
    setContent(undefined);
    const key = JSON.stringify([discussionId, entryId, path]);
    const receive = (event: Event) => {
      current = false;
      setContent((event as CustomEvent<Image>).detail);
    };
    const isInReply = image === "inline" || image === "seen";
    if (isInReply) loaded.addEventListener(key, receive);
    void window.octave.review.preview(discussionId, path, entryId, image).then(
      (result) => {
        if (!current) return;
        setContent(result);
        if (image && !isInReply && result.type === "image") loaded.dispatchEvent(new CustomEvent(key, { detail: result }));
      },
      () => { if (current) setContent({ type: "unavailable", reason: "changing" }); },
    );
    return () => {
      current = false;
      loaded.removeEventListener(key, receive);
    };
  }, [discussionId, path, entryId, image, attempt]);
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

/** Outside of a turn, such as in the file pane, the preview has only this picture. */
function Picture(props: PictureProps) {
  const isGrouped = useContext(ImageMembers) !== null;
  return isGrouped ? <GroupedPicture {...props} /> : <ImageGroup><GroupedPicture {...props} /></ImageGroup>;
}

function GroupedPicture({ discussionId, entryId, path, image, isImageRequest, fallback }: PictureProps) {
  const members = useContext(ImageMembers)!;
  const button = useRef<HTMLButtonElement>(null);
  const address = addressOf(image, path)!;
  const [broken, setBroken] = useState<Image>();
  const [drawn, setDrawn] = useState<Image>();
  const name = nameOf(path);
  const tip = usePathTip(path);
  const member = useMemo(() => ({ path, address, file: { type: "review.preview" as const, discussionId, path, ...(isImageRequest && { image: "open" as const }), ...(entryId && { entryId }) } }), [path, address, discussionId, entryId, isImageRequest]);
  // Only once it was drawn, because a damaged file also arrives as an image.
  const isDrawn = drawn === image;
  useEffect(() => (isDrawn ? members.join(button.current!, member) : undefined), [members, member, isDrawn]);
  if (broken === image) return fallback;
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

/** The content of a file in the pane beside the discussion. */
export function FileBody({ discussionId, path, line = 0, image }: { image: ImageTarget | undefined; discussionId: string; path: string; line: number | undefined }) {
  const [attempt, retry] = useState(0);
  const content = useFile(discussionId, path, image?.entryId, image && (attempt ? "retry" : "open"), attempt);
  const mark = useRef<HTMLElement>(null);
  useEffect(() => { mark.current?.scrollIntoView({ block: "center" }); }, [content]);
  return <>
    <Opal waiting={!content} label={image ? "Loading image" : "Loading file"} />
    {content && render(content)}
  </>;

  function render(content: Preview) {
    if (image || content.type === "image") {
      const failure = (
        <div className="image-failure">
          <code>{path}</code>
          <div role="alert">{imageProblem(content)}</div>
          <button className="outline" onClick={() => retry(n => n + 1)}>Retry</button>
        </div>
      );
      return content.type === "image" ? <Picture discussionId={discussionId} entryId={image?.entryId} path={path} image={content} isImageRequest={image !== undefined} fallback={failure} /> : failure;
    }
    if (content.type === "ambiguous" || content.type === "temporary-missing") return <p>{imageProblem(content)}</p>;
    if (content.type === "runner-problem") return <RunnerProblem problem={content.problem} onRetry={() => retry((count) => count + 1)} />;
    if (content.type !== "text" && content.type !== "link") return <p>{(content.type !== "remote" && explainContent(content)) || "File not found in this discussion."}</p>;
    const lines = content.text.split("\n");
    if (!(line > 0 && line <= lines.length)) return <pre>{content.text || "Empty file"}</pre>;
    const before = line > 1 ? lines.slice(0, line - 1).join("\n") + "\n" : "";
    const after = line < lines.length ? "\n" + lines.slice(line).join("\n") : "";
    return <pre>{before}<mark ref={mark}>{lines[line - 1] || " "}</mark>{after}</pre>;
  }
}

function imageProblem(content: Preview) {
  switch (content.type) {
    case "ambiguous": return "Several repositories have this file. Include the repository name in the path.";
    case "runner-problem": return runnerFileProblems[content.problem];
    case "temporary-missing": return "This temporary image may have been removed automatically. Try generating it again.";
    case "absent": return "The image could not be found at this path.";
    case "large": return `This image exceeds the ${maxImageBytes / 1024 / 1024} MB preview limit.`;
    case "unavailable":
      if (content.reason === "no-permission") return "Octave doesn’t have permission to read this image. Allow access and retry.";
      if (content.reason === "changing") return "The image could not be read. Try again.";
      return "Octave can’t preview images from this restricted location.";
    case "link": return "Octave can’t preview images from this restricted location.";
    default: return "The image is invalid or its format is unsupported.";
  }
}
