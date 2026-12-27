import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FrameView } from "./comment-layer.tsx";
import { prepareDesign } from "./preview-document.ts";
import { useMarkup, type Viewport } from "./use-studio.ts";

const viewports: Record<Viewport, number | null> = { pane: null, desktop: 1280, phone: 390 };

interface PreviewProps {
  revisionId: string;
  digest?: string | undefined;
  title: string;
  viewport: Viewport;
  /** Only a picture of it, inside a button. */
  isThumbnail?: boolean;
  /** The Studio reads the elements of a page without scripts. Such a page still runs nothing. */
  isReadable?: boolean;
  /** Over the page. */
  layer?: (view: FrameView) => React.ReactNode;
  /** What the preview leaves out. */
  children?: (missing: { scripts: number; files: number } | undefined) => React.ReactNode;
}

/**
 * Only the open workspace page may run scripts. Thumbnails and designs without files stay static.
 */
export function Preview({ revisionId, digest, title, viewport, isThumbnail = false, isReadable = false, layer, children }: PreviewProps) {
  const interactive = !!digest && !isThumbnail;
  const html = useMarkup(interactive ? undefined : revisionId, digest);
  const design = useMemo(() => (typeof html === "string" ? prepareDesign(html) : undefined), [html]);
  const frame = useRef<HTMLIFrameElement>(null);
  const [loads, setLoads] = useState(0);
  const canRead = isReadable && !interactive;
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
        {(design || interactive) && size && (
          <iframe
            // A new frame for each revision, so nothing of the last one stays, such as its scroll position.
            // The rights of a frame are settled when it loads, so other rights need a new one as well.
            key={`${revisionId}${canRead ? " readable" : ""}`}
            ref={frame}
            onLoad={() => setLoads((count) => count + 1)}
            title={title}
            sandbox={interactive ? "allow-scripts" : canRead ? "allow-same-origin" : ""}
            referrerPolicy="no-referrer"
            src={interactive ? `octave-studio://preview/${revisionId}/${digest}` : undefined}
            srcDoc={design?.preview}
            tabIndex={isThumbnail ? -1 : undefined}
            style={{ left, width, height: size.height / scale, transform: `scale(${scale})` }}
          />
        )}
        {(design || interactive) && size && layer?.({ frame, hasScripts: interactive, loads, scale, left, area: size })}
      </div>
      {children?.(design)}
    </>
  );
}
