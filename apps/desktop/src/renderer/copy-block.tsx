import { useEffect, useState } from "react";
import { Button } from "./ui/button.tsx";
import { createPortal } from "react-dom";
import type { Components, ExtraProps } from "react-markdown";
import "./copy-block.css";

type ElementNode = NonNullable<ExtraProps["node"]>;

// Markdown adds separator newlines between blocks and a final newline inside pre.
function plainText(node: ElementNode["children"][number]): string {
  if (node.type !== "element") return node.type === "text" ? node.value : "";
  if (node.tagName === "img") return String(node.properties.alt ?? "");
  if (["blockquote", "li", "ul", "ol", "table", "thead", "tbody", "tr"].includes(node.tagName)) {
    const separator = node.tagName === "tr" ? "\t" : ["blockquote", "li"].includes(node.tagName) ? "\n\n" : "\n";
    return node.children.filter(child => child.type === "element").map(plainText).join(separator);
  }
  const value = node.children.map(plainText).join("");
  return node.tagName === "pre" ? value.replace(/\n$/, "") : value;
}

function CopyBlock({ node, kind }: ExtraProps & { kind: "quote" | "code" }) {
  const [result, setResult] = useState<{ status: "copied" | "failed" }>();
  const status = result?.status;
  const [showIcon, setShowIcon] = useState(false);
  useEffect(() => {
    if (!result) return;
    const reset = window.setTimeout(() => setShowIcon(false), 1700);
    const timer = window.setTimeout(() => setResult(undefined), 2600);
    return () => {
      window.clearTimeout(reset);
      window.clearTimeout(timer);
    };
  }, [result]);

  async function copy() {
    if (!node) return;
    setResult(undefined);
    try {
      await window.octave.copyText(plainText(node));
      setResult({ status: "copied" });
    } catch {
      setResult({ status: "failed" });
    } finally {
      setShowIcon(true);
    }
  }

  return (
    <>
      <Button type="button" className="copy-block" title={`Copy ${kind}`} aria-label={`Copy ${kind}`} data-status={showIcon ? status : undefined} onClick={copy}>
        <svg aria-hidden="true" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
          {showIcon && status === "copied" ? <path d="M3 10l5 5L17 5" /> : <><rect x="7" y="7" width="10" height="11" rx="2" /><path d="M5 13H4Q2 13 2 11V4Q2 2 4 2H11Q13 2 13 4V5" /></>}
        </svg>
      </Button>
      {status && createPortal(
        <div role="status" className="copy-block-notice">
          {status === "failed" ? "Could not copy. Try again." : kind === "quote" ? "Quote copied" : "Code copied"}
        </div>, document.body)}
    </>
  );
}

export const copyBlocks: Components = {
  blockquote: ({ node, children }) => <blockquote><CopyBlock kind="quote" node={node} />{children}</blockquote>,
  pre: ({ node, children }) => <div className="reply-code"><pre>{children}</pre><CopyBlock kind="code" node={node} /></div>,
};
