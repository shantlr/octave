import type { Attachment, AttachmentPreview as Content } from "@octave/contracts";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Dialog } from "../controls.tsx";
import { describeSize } from "../review/review-text.ts";
import { useFrameEscape } from "../studio/use-frame-escape.ts";
import { Opal } from "../ui/opal.tsx";

/** One file of an idea, read when it is opened. The idea behind it stays as it is. */
export function AttachmentPreview({ file, onClose }: { file: Attachment; onClose: () => void }) {
  const [content, setContent] = useState<Content>();
  const [isBroken, setIsBroken] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let current = true;
    window.octave.previewAttachment(file.id, file.name).then(
      (result) => { if (current) setContent(result); },
      () => { if (current) setContent({ type: "missing" }); },
    );
    return () => { current = false; };
  }, [file.id, file.name]);
  // The viewer of a PDF keeps the keys to itself.
  useFrameEscape(area, onClose);

  // Not inside of the other dialog, which clips what it holds.
  return createPortal(
    <Dialog label="File preview" className="attachment-preview" onClose={onClose}>
      <header>
        <strong>{file.name}</strong>
        {content && "bytes" in content && <small>{describeSize(content.bytes)}</small>}
        <button type="button" className="quiet" onClick={onClose}>Close</button>
      </header>
      <div className="view" ref={area}>
        <Opal waiting={!content} label="Loading preview" />
        {content && <Preview name={file.name} content={isBroken ? { type: "other", bytes: 0 } : content} onBroken={() => setIsBroken(true)} />}
      </div>
    </Dialog>,
    document.body,
  );
}

function Preview({ name, content, onBroken }: { name: string; content: Content; onBroken: () => void }) {
  switch (content.type) {
    case "image":
      return <img src={`data:${content.mediaType};base64,${content.data}`} alt={name} draggable={false} onError={onBroken} />;
    case "text":
      return (
        <>
          <pre tabIndex={0}>{content.text || "Empty file"}</pre>
          {content.isCut && <p>Only the beginning of the file is shown.</p>}
        </>
      );
    case "pdf":
      return <iframe title={name} src={`${content.address}#toolbar=0&navpanes=0`} />;
    case "missing":
      return <p role="status">This file could not be read. Remove it or attach it again.</p>;
    case "other":
      return <p role="status">Preview unavailable. Your attachment is still in the idea.</p>;
  }
}
