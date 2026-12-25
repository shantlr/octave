import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { prepareDesign } from "./preview-document.ts";
import { useMarkup, type Viewport } from "./use-studio.ts";

const viewports: Record<Viewport, number | null> = { pane: null, desktop: 1280, phone: 390 };

interface PreviewProps {
  revisionId: string;
  title: string;
  viewport: Viewport;
  /** Only a picture of it, inside a button. */
  isThumbnail?: boolean;
  /** What the preview leaves out. */
  children?: (missing: { scripts: number; files: number } | undefined) => React.ReactNode;
}

/**
 * Shows markup from an agent or the clipboard. The empty sandbox gives the frame an origin of its own and takes away scripts, forms,
 * windows and everything automatic. The policy inside the page takes away the network and files. Never add a permission here.
 */
export function Preview({ revisionId, title, viewport, isThumbnail = false, children }: PreviewProps) {
  const html = useMarkup(revisionId);
  const design = useMemo(() => (typeof html === "string" ? prepareDesign(html) : undefined), [html]);
  const area = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number }>();
  useLayoutEffect(() => {
    const measure = () => setSize({ width: area.current!.clientWidth, height: area.current!.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(area.current!);
    return () => observer.disconnect();
  }, []);

  const width = viewports[viewport] ?? size?.width ?? 0;
  // A narrow pane shows the whole width in small. Nothing is ever enlarged.
  const scale = size && width > 0 ? Math.min(1, size.width / width) : 1;
  const left = size ? Math.max(0, (size.width - width) / 2) : 0;
  return (
    <>
      <div ref={area} className="preview">
        {html === null && <p role={isThumbnail ? undefined : "alert"}>This design could not be read.</p>}
        {design && size && (
          <iframe
            // A new frame for each revision, so nothing of the last one stays, such as its scroll position.
            key={revisionId}
            title={title}
            sandbox=""
            referrerPolicy="no-referrer"
            srcDoc={design.preview}
            tabIndex={isThumbnail ? -1 : undefined}
            style={{ left, width, height: size.height / scale, transform: `scale(${scale})` }}
          />
        )}
      </div>
      {children?.(design)}
    </>
  );
}
