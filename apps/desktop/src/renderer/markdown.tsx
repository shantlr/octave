import { webAddress, type PassageComment } from "@octave/contracts";
import { Component, createContext, Fragment, memo, useContext, useDeferredValue, useRef, useState, type MouseEvent, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { usePassageHighlights } from "./comments.tsx";

const IsInLink = createContext(false);

const components: Components = {
  // The discussion title is the only heading of the first level.
  h1: "h2",
  h2: "h3",
  h3: "h4",
  h4: "h5",
  h5: "h6",
  a: ({ href, children }) => {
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
  // Loading an image would tell its server that the reply was read, so there is only a link to it.
  img: function Image({ src, alt }) {
    const isInLink = useContext(IsInLink);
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
  spread?: boolean | null;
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
const separateBlocks = () => (root: Block) => separate(root);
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

/** Builds elements from the text and never HTML. Tags in the text are shown as they were written. */
const Rendered = memo(function Rendered({ text }: { text: string }) {
  return (
    <PlainOnError text={text}>
      <ReactMarkdown remarkPlugins={plugins} components={components}>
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
  entryId: string;
  /** Only the text of a finished reply stays the way it is, so only there can a comment refer to a passage. */
  isFinished: boolean;
  comments: PassageComment[] | undefined;
}

export function Markdown({ text, entryId, isFinished, comments }: MarkdownProps) {
  // Typing goes first. A long reply that still grows may skip a few steps.
  const shown = useDeferredValue(text);
  const card = useRef<HTMLDivElement>(null);
  const reply = useRef<HTMLDivElement>(null);
  usePassageHighlights(reply, comments, shown);
  const [address, setAddress] = useState("");
  const [status, setStatus] = useState("");

  const showAddress = (event: MouseEvent) => {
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

  return (
    <>
      <div ref={reply} className="markdown" data-testid="reply-text" data-entry={isFinished && shown === text ? entryId : undefined} onClick={showAddress}>
        {splitParts(shown).map((part, index) => (
          <Fragment key={index}>
            {index > 0 && "\n"}
            <Rendered text={part} />
          </Fragment>
        ))}
      </div>
      <div ref={card} popover="auto" className="popover address" role="dialog" aria-label="Link address">
        <code>{address}</code>
        <div>
          <button type="button" className="primary" onClick={() => void open()}>
            {address.startsWith("mailto:") ? "Open in mail app" : "Open in browser"}
          </button>
          <button type="button" className="outline" onClick={() => void copy()}>
            Copy address
          </button>
          <span role="status">{status}</span>
        </div>
      </div>
    </>
  );
}
