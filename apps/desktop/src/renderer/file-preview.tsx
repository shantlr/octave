import { createPortal } from "react-dom";
import type { Entry, ReviewResults } from "@octave/contracts";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Dialog, Icon } from "./controls.tsx";
import { useResizableWidth } from "./resize.ts";
import { addressOf } from "./review/image-view.tsx";
import { explainContent } from "./review/review-text.ts";

export const ImageEntry = createContext<string | undefined>(undefined);
const Files = createContext<{ discussionId: string; open: (target: string) => void } | null>(null);
export function MessageColumn({ discussionId, open, children }: { discussionId: string; open: (target: string) => void; children: ReactNode }) {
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

function useFile(discussionId: string, path: string) {
  const entryId = useContext(ImageEntry);
  const [content, setContent] = useState<ReviewResults["review.preview"]>();
  useEffect(() => {
    let current = true;
    setContent(undefined);
    void window.octave.review.preview(discussionId, path, entryId).then(
      (result) => { if (current) setContent(result); },
      () => { if (current) setContent({ type: "absent" }); },
    );
    return () => { current = false; };
  }, [discussionId, path, entryId]);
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
  const content = useFile(discussionId, path);
  const address = content && content.type !== "ambiguous" && addressOf(content, path);
  if (!content) return <span title="Loading image…">{children}</span>;
  if (!address) return <span title={path}>{children} <small>(image unavailable)</small></span>;
  return <Picture path={path} address={address} data={content.type === "image" ? content.data : undefined} />;
}

function Picture({ path, address, data }: { path: string; address: string; data: string | undefined }) {
  const [broken, setBroken] = useState(false);
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState("");
  const save = async () => {
    if (!data) return;
    const result = await window.octave.exportImage(name, data).catch(() => undefined);
    setStatus(result?.status === "saved" ? "Saved" : result?.status === "cancelled" ? "" : "Could not save");
  };
  const name = path.split("/").at(-1)!;
  if (broken) return <span>{name} <small>(image unavailable)</small></span>;
  return (
    <>
      <button className="file-thumbnail" onClick={() => setOpen(true)} title={path} aria-label={`Enlarge ${name}`}>
        <img src={address} alt={name} onError={() => setBroken(true)} />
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

export function FilePane({ discussionId, target, onClose }: { discussionId: string; target: string; onClose: () => void }) {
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
        <header><strong title={path}>{path}</strong><button className="quiet" aria-label="Close file preview" title="Close file preview (Esc)" onClick={onClose}><Icon name="close" /></button></header>
        <FileBody key={target} discussionId={discussionId} path={path} line={Number(location.exec(target)?.[1])} />
      </aside>
    </>
  );
}

function FileBody({ discussionId, path, line }: { discussionId: string; path: string; line: number }) {
  const content = useFile(discussionId, path);
  const mark = useRef<HTMLElement>(null);
  useEffect(() => { mark.current?.scrollIntoView({ block: "center" }); }, [content]);
  if (!content) return <p>Loading file…</p>;
  if (content.type === "ambiguous") return <p>Several repositories have this file. Include the repository name in the path.</p>;
  if (content.type === "image") return <Picture path={path} address={addressOf(content, path)!} data={content.data} />;
  if (content.type !== "text" && content.type !== "link") return <p>{explainContent(content) ?? "File not found in this discussion."}</p>;
  const lines = content.text.split("\n");
  if (!(line > 0 && line <= lines.length)) return <pre>{content.text || "Empty file"}</pre>;
  const before = line > 1 ? lines.slice(0, line - 1).join("\n") + "\n" : "";
  const after = line < lines.length ? "\n" + lines.slice(line).join("\n") : "";
  return <pre>{before}<mark ref={mark}>{lines[line - 1] || " "}</mark>{after}</pre>;
}
