import { useShallow } from "zustand/react/shallow";
import { useWorkspaceStore } from "./workspace.ts";
import { entriesOf } from "./conversation/selectors.ts";
import type { ImageTarget } from "./panes.ts";
import { maxImageBytes, type SessionFile, type ImageRequest, type ReviewResults } from "@octave/contracts";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Download, Video } from "./session-file.tsx";
import { Icon } from "./controls.tsx";
import { ImageDialog } from "./image-dialog.tsx";
import { RightPane } from "./right-pane.tsx";
import { addressOf } from "./review/image-view.tsx";
import { explainContent } from "./review/review-text.ts";

export const ImageEntry = createContext<string | undefined>(undefined);
/** Whether the reply can still create the images that it mentions. */
export const IsGrowing = createContext(false);
export const Files = createContext<{ discussionId: string; open: (target: string, image?: ImageTarget) => void } | null>(null);
export function MessageColumn({ discussionId, open, children }: { discussionId: string; open: (target: string, image?: ImageTarget) => void; children: ReactNode }) {
  return <Files value={{ discussionId, open }}><div className="column">{children}</div></Files>;
}

const location = /(?:#L|:)(\d+)(?:C\d+|:\d+|[-–]L?\d+)?$/i;
const isImage = /\.(?:png|jpe?g|gif|webp|avif|ico|bmp|svg)$/i;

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
    if (image === "inline") loaded.addEventListener(key, receive);
    void window.octave.review.preview(discussionId, path, entryId, image).then(
      (result) => {
        if (!current) return;
        setContent(result);
        if (image && image !== "inline" && result.type === "image") loaded.dispatchEvent(new CustomEvent(key, { detail: result }));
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
  const path = target.replace(location, "");
  if (image || isImage.test(path)) return <Thumbnail key={path} discussionId={files.discussionId} path={path}>{children}</Thumbnail>;
  return <button className="file-link" title={target} onClick={() => files.open(target)}>{children}</button>;
}

function Thumbnail({ discussionId, path, children }: { discussionId: string; path: string; children: ReactNode }) {
  const files = useContext(Files)!;
  const entryId = useContext(ImageEntry);
  const isGrowing = useContext(IsGrowing);
  const [mayAppear, setMayAppear] = useState(isGrowing);
  const [attempt, setAttempt] = useState(0);
  const content = useFile(discussionId, path, entryId, "inline", attempt);
  // An agent can name an image before it creates it. The end of the reply is the time to look once more.
  useEffect(() => {
    if (isGrowing || !mayAppear || !content) return;
    setMayAppear(false);
    if (content.type !== "image") setAttempt(1);
  }, [isGrowing, mayAppear, content]);
  if (!content) return <span title="Loading image…">{children}</span>;
  const fallback = (
    <button className="file-link" title={path} onClick={() => files.open(path, { entryId })}>
      {children} <small>(image unavailable)</small>
    </button>
  );
  return content.type === "image" ? <Picture discussionId={discussionId} entryId={entryId} path={path} image={content} fallback={fallback} /> : fallback;
}

function Picture({ discussionId, entryId, path, image, fallback }: { discussionId: string; entryId: string | undefined; path: string; image: Image; fallback: ReactNode }) {
  const address = addressOf(image, path)!;
  const [broken, setBroken] = useState<Image>();
  const [open, setOpen] = useState(false);
  const name = path.split("/").at(-1)!;
  if (broken === image) return fallback;
  return (
    <>
      <button className="file-thumbnail" onClick={() => setOpen(true)} title={path} aria-label={`Enlarge ${name}`}>
        <img src={address} alt={name} onError={() => setBroken(image)} />
      </button>
      {open && (
        <ImageDialog name={name} address={address} status="" onClose={() => setOpen(false)}>
          <Download file={{ type: "review.preview", discussionId, path, ...(entryId && { entryId }) }} />
        </ImageDialog>
      )}
    </>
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

export function FilePane({ discussionId, target, image, onClose }: { image: ImageTarget | undefined; discussionId: string; target: string; onClose: () => void }) {
  const path = image?.attachmentId ? target : target.replace(location, "");
  const file = useMemo<SessionFile>(() => image?.attachmentId
    ? { type: "attachment.load", attachmentId: image.attachmentId, name: path }
    : { type: "review.preview", discussionId, path, ...(image?.entryId && { entryId: image.entryId }) }, [discussionId, path, image?.entryId, image?.attachmentId]);
  const key = JSON.stringify([discussionId, target, image]);
  return (
    <RightPane className="reference-pane" label="File preview" resizeLabel="Resize file preview" initialWidth={Math.round(window.innerWidth * 0.44)} limits={{ min: 280, max: 4096 }} onWidth={async () => {}} onClose={onClose}>
      <header><strong title={path}><bdi>{path.split("/").at(-1)}</bdi></strong><Download key={key} file={file} /><button className="quiet" aria-label="Close file preview" title="Close file preview (Esc)" onClick={onClose}><Icon name="close" /></button></header>
      {/\.(mp4|m4v|mov|webm|ogv|ogg|mkv)$/i.test(path) ? <Video key={key} file={file} /> :
        image?.attachmentId ? <p>Preview unavailable for this file type.</p> :
        <FileBody key={key} image={image} discussionId={discussionId} path={path} line={Number(location.exec(target)?.[1])} />}
    </RightPane>
  );
}

function FileBody({ discussionId, path, line, image }: { image: ImageTarget | undefined; discussionId: string; path: string; line: number }) {
  const [attempt, retry] = useState(0);
  const content = useFile(discussionId, path, image?.entryId, image && (attempt ? "retry" : "open"), attempt);
  const mark = useRef<HTMLElement>(null);
  useEffect(() => { mark.current?.scrollIntoView({ block: "center" }); }, [content]);
  if (!content) return <p>Loading file…</p>;
  if (image || content.type === "image") {
    const failure = (
      <div className="image-failure">
        <code>{path}</code>
        <div role="alert">{imageProblem(content)}</div>
        <button className="outline" onClick={() => retry(n => n + 1)}>Retry</button>
      </div>
    );
    return content.type === "image" ? <Picture discussionId={discussionId} entryId={image?.entryId} path={path} image={content} fallback={failure} /> : failure;
  }
  if (content.type === "ambiguous" || content.type === "temporary-missing") return <p>{imageProblem(content)}</p>;
  if (content.type !== "text" && content.type !== "link") return <p>{explainContent(content) ?? "File not found in this discussion."}</p>;
  const lines = content.text.split("\n");
  if (!(line > 0 && line <= lines.length)) return <pre>{content.text || "Empty file"}</pre>;
  const before = line > 1 ? lines.slice(0, line - 1).join("\n") + "\n" : "";
  const after = line < lines.length ? "\n" + lines.slice(line).join("\n") : "";
  return <pre>{before}<mark ref={mark}>{lines[line - 1] || " "}</mark>{after}</pre>;
}

function imageProblem(content: Preview) {
  switch (content.type) {
    case "ambiguous": return "Several repositories have this file. Include the repository name in the path.";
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
