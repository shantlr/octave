import { createPortal } from "react-dom";
import type { ImageTarget } from "./panes.ts";
import { maxImageBytes, type ImageRequest, type Entry, type ReviewResults } from "@octave/contracts";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Dialog, Icon } from "./controls.tsx";
import { useResizableWidth } from "./resize.ts";
import { addressOf } from "./review/image-view.tsx";
import { explainContent } from "./review/review-text.ts";

export const ImageEntry = createContext<string | undefined>(undefined);
const Files = createContext<{ discussionId: string; open: (target: string, image?: ImageTarget) => void } | null>(null);
export function MessageColumn({ discussionId, open, children }: { discussionId: string; open: (target: string, image?: ImageTarget) => void; children: ReactNode }) {
  return <Files value={{ discussionId, open }}><div className="column">{children}</div></Files>;
}

const location = /(?:#L|:)(\d+)(?:C\d+|:\d+|[-–]L?\d+)?$/i;
const isImage = /\.(?:png|jpe?g|gif|webp|avif|ico|bmp|svg)$/i;

export function localTarget(href: string) {
  try {
    const target = decodeURIComponent(href.replace(/^sandbox:(?=\/)/, "").replace(/^file:\/\/(?=\/)/, ""));
    if (/^(?:[a-z][\w+.-]*:|\/\/|#)/i.test(target.replace(location, "")) || /[\0\n\r]/.test(target)) return;
    if (/^(?:\/|\.\/)|\.[\w-]+$/.test(target.replace(location, ""))) return target;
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
  const content = useFile(discussionId, path, entryId, "inline");
  if (!content) return <span title="Loading image…">{children}</span>;
  const fallback = (
    <button className="file-link" title={path} onClick={() => files.open(path, { entryId })}>
      {content.type === "external" ? <>Load and keep image · {path}</> : <>{children} <small>(image unavailable)</small></>}
    </button>
  );
  return content.type === "image" ? <Picture path={path} image={content} fallback={fallback} /> : fallback;
}

function Picture({ path, image, fallback }: { path: string; image: Image; fallback: ReactNode }) {
  const address = addressOf(image, path)!;
  const data = image.mediaType === "image/svg+xml" ? undefined : image.data;
  const [broken, setBroken] = useState<Image>();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState("");
  const save = async () => {
    if (!data) return;
    const result = await window.octave.exportImage(name, data).catch(() => undefined);
    setStatus(result?.status === "saved" ? "Saved" : result?.status === "cancelled" ? "" : "Could not save");
  };
  const name = path.split("/").at(-1)!;
  if (broken === image) return fallback;
  return (
    <>
      <button className="file-thumbnail" onClick={() => setOpen(true)} title={path} aria-label={`Enlarge ${name}`}>
        <img src={address} alt={name} onError={() => setBroken(image)} />
      </button>
      {open && createPortal(
        <Dialog label="Image preview" className="file-picture" onClose={() => setOpen(false)}>
          <div>
            <strong>{name}</strong>
            <span role="status">{status}</span>
            {data && <button className="outline" onClick={() => void save()}>Save image</button>}
          </div>
          <img src={address} alt={name} />
        </Dialog>, document.body
      )}
    </>
  );
}

/** Refresh after a turn finishes, keeping earlier pictures mounted during the next turn. */
export function useGeneratedImages(discussionId: string, lastFinished: string | undefined, entries: Map<string, Entry[]>) {
  const [images, setImages] = useState<ReviewResults["review.generated"]>([]);
  useEffect(() => {
    if (!lastFinished) return;
    let current = true;
    void window.octave.review.generated(discussionId).then((files) => { if (current) setImages(files); }).catch(() => {});
    return () => { current = false; };
  }, [discussionId, lastFinished]);
  return useMemo(() => {
    const groups = new Map<string | null, string[]>();
    if (!images.length) return groups;
    const messages = Array.from(entries.values()).flat().filter(({ role }) => role === "agent");
    for (const { path, runId } of images) {
      if (messages.some((entry) => (runId === null || entry.runId === runId) && entry.text.includes(path))) continue;
      const paths = groups.get(runId) ?? [];
      paths.push(path);
      groups.set(runId, paths);
    }
    return groups;
  }, [images, entries]);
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
  const { width, dividerProps } = useResizableWidth({
    label: "Resize file preview", initial: Math.round(window.innerWidth * 0.46), side: "right",
    limits: { min: 280, max: 4096 }, save: async () => {},
    room: () => window.innerWidth - (document.querySelector<HTMLElement>(".conversation")?.offsetLeft ?? 0) - 320,
  });
  const path = target.replace(location, "");
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.repeat) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      // The browser closes these itself, after this event.
      if (document.querySelector("dialog[open], :popover-open")) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);
  return (
    <>
      <div className="divider" {...dividerProps} />
      <aside className="reference-pane" aria-label="File preview" style={{ width }}>
        <header><strong title={path}><bdi>{path}</bdi></strong><button className="quiet" aria-label="Close file preview" title="Close file preview (Esc)" onClick={onClose}><Icon name="close" /></button></header>
        <FileBody key={JSON.stringify([discussionId, target, image])} image={image} discussionId={discussionId} path={path} line={Number(location.exec(target)?.[1])} />
      </aside>
    </>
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
    return content.type === "image" ? <Picture path={path} image={content} fallback={failure} /> : failure;
  }
  if (content.type === "ambiguous" || content.type === "external" || content.type === "temporary-missing") return <p>{imageProblem(content)}</p>;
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
