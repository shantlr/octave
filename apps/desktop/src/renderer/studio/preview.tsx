import type { DesignRevision } from "@octave/contracts";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FrameView } from "./comment-layer.tsx";
import { isDividerHeld } from "../resize-handle.tsx";
import { prepareDesign } from "./preview-document.ts";
import { useMarkup, type Viewport } from "./use-studio.ts";

const viewports: Record<Viewport, number | null> = { auto: null, desktop: 1280, phone: 390 };

interface PageProps {
  /** Another page gets a new frame. */
  id: string;
  /** Undefined while it loads, `null` when it could not be read. */
  html: string | null | undefined;
  /** Where a page with scripts comes from. It needs no `html`. */
  address?: string | undefined;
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

interface PreviewProps extends Omit<PageProps, "id" | "html" | "address"> {
  revisionId: string;
  studio?: DesignRevision["studio"];
}

/**
 * Only the open workspace page may run scripts. Thumbnails and designs without files stay static.
 */
export function Preview({ revisionId, studio, ...rest }: PreviewProps) {
  const interactive = studio !== undefined && !rest.isThumbnail;
  const html = useMarkup(interactive ? undefined : revisionId, studio?.digest);
  return <PreviewPage {...rest} id={revisionId} html={html} address={interactive ? `octave-studio://preview/${revisionId}/${studio.digest}/${studio.path}/index.html` : undefined} />;
}

/** One page, wherever it was read from. */
export function PreviewPage({ id, html, address, title, viewport, isThumbnail = false, isReadable = false, layer, children }: PageProps) {
  const interactive = address !== undefined;
  const design = useMemo(() => (typeof html === "string" ? prepareDesign(html) : undefined), [html]);
  const frame = useRef<HTMLIFrameElement>(null);
  const [loads, setLoads] = useState(0);
  const canRead = isReadable && !interactive;
  const area = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number }>();
  useLayoutEffect(() => {
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = area.current!;
      setSize((last) => (last?.width === width && last.height === height ? last : { width, height }));
    };
    measure();
    // The page is in a process of its own, and the window waits for it after each new size. So it gets one when the divider is released.
    const observer = new ResizeObserver(() => isDividerHeld() || measure());
    observer.observe(area.current!);
    window.addEventListener("lostpointercapture", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("lostpointercapture", measure);
    };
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
            key={`${id}${canRead ? " readable" : ""}`}
            ref={frame}
            onLoad={() => setLoads((count) => count + 1)}
            title={title}
            sandbox={interactive ? "allow-scripts" : canRead ? "allow-same-origin" : ""}
            referrerPolicy="no-referrer"
            src={address}
            srcDoc={interactive ? undefined : design?.preview}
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
