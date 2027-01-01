import { SessionLink } from "./session-link.tsx";
import { Popover } from "./ui/popover.tsx";
import { ImageEntry, FileLink, localTarget, PossibleFileLink, Redrawn } from "./file-preview.tsx";
import { pathPattern, webAddress, type PassageComment } from "@octave/contracts";
import { Component, createContext, createElement, Fragment, memo, useContext, useDeferredValue, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type MouseEvent, type ReactNode } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { briefPlugin } from "./brief/marks.ts";
import { foldPlugin } from "./fold-plugin.ts";
import { usePassageHighlights } from "./comments.tsx";
import { Button } from "./ui/button.tsx";
import { copyBlocks } from "./copy-block.tsx";

export const OpenSession = createContext<((id: string) => void) | null>(null);
const IsInLink = createContext(false);

const components: Components = {
  // The discussion title is the only heading of the first level.
  h1: "h2",
  h2: "h3",
  h3: "h4",
  h4: "h5",
  h5: "h6",
  a: function Link({ href, children, node }) {
    const open = useContext(OpenSession);
    const session = href?.match(/^#session-([\w-]+)$/)?.[1];
    if (session && open) return (
      <IsInLink value={true}>
        <SessionLink key={session} id={session} open={open}>{children}</SessionLink>
      </IsInLink>
    );
    const target = href && localTarget(href);
    if (target && node?.properties["dataPossible"]) return <PossibleFileLink target={target}>{children}</PossibleFileLink>;
    if (target) return <FileLink target={target}><IsInLink value={true}>{children}</IsInLink></FileLink>;
    const address = href === undefined ? undefined : webAddress(href);
    return (
      <IsInLink value={address !== undefined}>
        {address === undefined ? (
          <span title={href}>{children}</span>
        ) : (
          <a href={address} title={address} draggable={false}>
            {children}
          </a>
        )}
      </IsInLink>
    );
  },
  // Loading a remote image would tell its server that the reply was read, so there is only a link to it.
  img: function Image({ src, alt }) {
    const isInLink = useContext(IsInLink);
    const target = typeof src === "string" && localTarget(src);
    if (target && !isInLink) return <FileLink target={target} image>{alt || target}</FileLink>;
    const address = typeof src === "string" ? webAddress(src) : undefined;
    const label = `Image: ${alt || "no description"}`;
    if (address === undefined || isInLink) return <span>{label}</span>;
    return (
      <a href={address} title={address} draggable={false}>
        {label}
      </a>
    );
  },
  table: ({ children }) => (
    <div className="table">
      <table>{children}</table>
    </div>
  ),
};

interface Block {
  type: string;
  value?: string;
  url?: string;
  spread?: boolean | null;
  data?: { hProperties: Record<string, string> };
  children?: Block[];
}

const paragraph = (text = ""): Block => ({ type: "paragraph", children: [{ type: "text", value: text }] });

/** Far more than anyone writes. Each level costs time and stack, so `PlainOnError` takes over beyond it. */
const maxDepth = 100;

function separate(block: Block, depth = 0) {
  if (depth > maxDepth) throw new Error("This reply is nested too deeply");
  // Text beside a nested list needs its own paragraph. Chromium leaves the line out of a selection that ends to the right of it.
  if (block.type === "listItem") block.spread = true;
  // Blocks of HTML would run together on one line.
  if (block.children && ["root", "blockquote", "listItem"].includes(block.type)) block.children = block.children.map((child) => (child.type === "html" ? paragraph(child.value) : child));
  // Agents put related facts on lines of their own. Plain Markdown would join them.
  block.children = block.children?.flatMap((child) => (child.type === "text" && child.value?.includes("\n") ? separateLines(child.value) : [child])) ?? [];
  for (const child of block.children) separate(child, depth + 1);
}
const separateLines = (text: string) => text.split("\n").flatMap((value, index): Block[] => [...(index > 0 ? [{ type: "break" }] : []), { type: "text", value }]);
// Recognise file references in prose and inline code, leaving examples and existing links alone.
function linkPaths(node: Block) {
  if (!node.children || ["link", "linkReference", "image", "code"].includes(node.type)) return;
  node.children = node.children.flatMap((child): Block[] => {
    if (child.type === "inlineCode" && child.value && !/\s/.test(child.value) && localTarget(child.value) && (child.value.includes("/") || child.value.match(pathPattern)?.[0] === child.value)) {
      return [{ type: "link", url: child.value, children: [child] }];
    }
    // Only the disk can tell a path with spaces from a command.
    if (child.type === "inlineCode" && child.value && /\s/.test(child.value) && localTarget(child.value) && /\/|\.\w{1,10}(?::\d+)?$/.test(child.value)) {
      return [{ type: "link", url: child.value, data: { hProperties: { dataPossible: "yes" } }, children: [child] }];
    }
    if (child.type !== "text" || !child.value) {
      linkPaths(child);
      return [child];
    }
    const parts: Block[] = [];
    let start = 0;
    for (const match of child.value.matchAll(pathPattern)) {
      if (match.index > start) parts.push({ type: "text", value: child.value.slice(start, match.index) });
      parts.push({ type: "link", url: match[0], children: [{ type: "text", value: match[0] }] });
      start = match.index + match[0].length;
    }
    if (start < child.value.length) parts.push({ type: "text", value: child.value.slice(start) });
    return parts;
  });
}
const separateBlocks = () => (root: Block) => {
  separate(root);
  linkPaths(root);
};
const plugins = [remarkGfm, separateBlocks];

/** Shows the plain text of a part that cannot be drawn, such as thousands of nested quotes. Otherwise it would take the window with it. */
class PlainOnError extends Component<{ text: string; children: ReactNode }, { hasFailed: boolean }> {
  override state = { hasFailed: false };
  static getDerivedStateFromError() {
    return { hasFailed: true };
  }
  override render() {
    return this.state.hasFailed ? <p className="plain">{this.props.text}</p> : this.props.children;
  }
}

interface RenderedProps {
  text: string;
  reply?: boolean;
  brief?: boolean;
  before?: string | undefined;
  /** Gets everything after the opening paragraph. */
  fold?: ComponentType<{ children?: ReactNode }> | undefined;
}

const replyComponents = { ...components, ...copyBlocks };

/** Builds elements from the text and never HTML. Tags in the text are shown as they were written. */
export const Rendered = memo(function Rendered({ text, reply, brief = false, before, fold }: RenderedProps) {
  const marks = useMemo(() => [...(brief ? [briefPlugin(text, before)] : []), ...(fold ? [foldPlugin] : [])], [text, brief, before, fold]);
  // No text leads to a `div` by itself, because tags are never read as HTML.
  const parts = useMemo(() => (fold ? { ...components, div: ({ children }: { children?: ReactNode }) => createElement(fold, null, children) } : components), [fold]);
  return (
    <PlainOnError text={text}>
      <ReactMarkdown urlTransform={(url) => localTarget(url) ? url : defaultUrlTransform(url)} remarkPlugins={plugins} rehypePlugins={marks} components={reply ? replyComponents : parts}>
        {text}
      </ReactMarkdown>
    </PlainOnError>
  );
});

/**
 * Cuts a reply where a new part surely starts, so that only the last part is read again while text arrives.
 * That is a heading or a sentence at the start of a line, after an empty line and outside of code.
 */
function splitParts(text: string) {
  // A definition can be used anywhere in the text.
  if (/^ {0,3}\[[^\]]+\]:/m.test(text)) return [text];
  const parts: string[] = [];
  let fence = "";
  let start = 0;
  let position = 0;
  let isAfterEmpty = false;
  for (const line of text.split("\n")) {
    const mark = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (mark?.[1]!.startsWith(fence) && mark[2]!.trim() === "") fence = "";
    } else if (mark) fence = mark[1]!;
    else if (isAfterEmpty && /^(?:#|\p{L})/u.test(line)) {
      parts.push(text.slice(start, position));
      start = position;
    }
    isAfterEmpty = line.trim() === "";
    position += line.length + 1;
  }
  return [...parts, text.slice(start)];
}

interface MarkdownProps {
  text: string;
  /** `null` for the brief of the discussion. */
  entryId: string | null;
  /** An earlier text of the brief. What changed since is marked, and no comment loses its place. */
  before?: string | undefined;
  comments: PassageComment[] | undefined;
}

export function Markdown({ text, entryId, comments, before }: MarkdownProps) {
  // Kept together, because a later reply can take the place of this one while its text is still on the page.
  const reading = useMemo(() => ({ text, entryId }), [text, entryId]);
  // Typing goes first. A long reply that still grows may skip a few steps.
  const deferred = useDeferredValue(reading);
  // Replacing a text node during a drag collapses the browser selection.
  const [selecting, setSelecting] = useState<typeof reading>();
  const source = selecting ?? deferred;
  const shown = source.text;
  useLayoutEffect(() => {
    if (selecting === undefined) return;
    const resume = () => setSelecting(undefined);
    window.addEventListener("mouseup", resume);
    window.addEventListener("dragend", resume);
    window.addEventListener("blur", resume);
    return () => {
      window.removeEventListener("mouseup", resume);
      window.removeEventListener("dragend", resume);
      window.removeEventListener("blur", resume);
    };
  }, [selecting]);
  const reply = useRef<HTMLDivElement>(null);
  const [redraws, setRedraws] = useState(0);
  const [redrawn] = useState(() => () => setRedraws((count) => count + 1));
  usePassageHighlights(reply, comments, shown, redraws);
  const link = useLinkAddress();

  return (
    <>
      <div
        ref={reply}
        className="markdown"
        data-testid="reply-text"
        {...(source.entryId === null ? { "data-brief": "" } : { "data-entry": source.entryId })}
        onMouseDown={(event) => {
          if (event.button === 0) setSelecting(source);
        }}
        onClick={link.show}
      >
        {(source.entryId === null ? [shown] : splitParts(shown)).map((part, index) => (
          <Fragment key={index}>
            {index > 0 && "\n"}
            <ImageEntry value={source.entryId ?? undefined}><Redrawn value={redrawn}><Rendered text={part} reply={source.entryId !== null} brief={source.entryId === null} before={before} /></Redrawn></ImageEntry>
          </Fragment>
        ))}
      </div>
      {link.card}
    </>
  );
}

/** Text that takes no comments and does not grow. Its links work as in a reply. */
export function PlainMarkdown({ text, className, fold }: Pick<RenderedProps, "text" | "fold"> & { className: string }) {
  const link = useLinkAddress();
  return (
    <>
      <div className={`markdown ${className}`} onClick={link.show}>
        <Rendered text={text} fold={fold} />
      </div>
      {link.card}
    </>
  );
}

/** A link never opens by itself. It shows where it leads, and the person decides. */
function useLinkAddress() {
  const card = useRef<HTMLDivElement>(null);
  const [address, setAddress] = useState("");
  const [status, setStatus] = useState("");

  const showAddress = (event: MouseEvent) => {
    if (event.defaultPrevented) return;
    const link = (event.target as Element).closest("a");
    if (!link) return;
    event.preventDefault();
    setAddress(link.href);
    setStatus("");
    card.current!.showPopover({ source: link });
  };
  const open = async () => {
    const result = await window.octave.openLink(address).catch(() => undefined);
    if (result?.status === "opened") card.current?.hidePopover();
    else setStatus("Could not open it. Copy the address instead.");
  };
  const copy = () =>
    window.octave.copyText(address).then(
      () => setStatus("Copied"),
      () => setStatus("Could not copy the address."),
    );

  return {
    show: showAddress,
    card: (
      <Popover ref={card} className="popover address" role="dialog" aria-label="Link address">
        <code>{address}</code>
        <div>
          <Button type="button" className="primary" onClick={open}>
            {address.startsWith("mailto:") ? "Open in mail app" : "Open in browser"}
          </Button>
          <button type="button" className="outline" onClick={() => void copy()}>
            Copy address
          </button>
          <span role="status">{status}</span>
        </div>
      </Popover>
    ),
  };
}
