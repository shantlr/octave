import type { DesignRevision } from "@octave/contracts";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FrameView } from "./comment-layer.tsx";
import { isDividerHeld } from "../resize-handle.tsx";
import { phoneLayout, type PhoneView } from "./devices.ts";
import "./device.css";
import { prepareDesign } from "./preview-document.ts";
import { useMarkup, type Viewport } from "./use-studio.ts";

/** A phone without a device is only a picture in a list. */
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
  /** Around the page while `viewport` is a phone. */
  phone?: PhoneView;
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

/** The page fills the area. A narrow pane shows the whole width in small. Nothing is ever enlarged. */
function pageLayout(fixed: number | null, area: { width: number; height: number }) {
  const width = fixed ?? area.width;
  const scale = width > 0 ? Math.min(1, area.width / width) : 1;
  return { scale, left: Math.max(0, (area.width - width) / 2), top: 0, width, height: area.height / scale, radius: 0 };
}

/** One page, wherever it was read from. */
export function PreviewPage({ id, html, address, title, viewport, phone, isThumbnail = false, isReadable = false, layer, children }: PageProps) {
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

  const hasPage = design !== undefined || interactive;
  const inPhone = viewport === "phone" && phone && size && hasPage ? { ...phone, ...phoneLayout(phone, size) } : undefined;
  const place = inPhone ? { scale: inPhone.scale, ...inPhone.screen } : size && pageLayout(viewports[viewport], size);
  return (
    <>
      <div ref={area} className={inPhone ? "preview with-phone" : "preview"}>
        {html === null && <p role={isThumbnail ? undefined : "alert"}>This design could not be read.</p>}
        {inPhone && <div className="phone-body" data-body={inPhone.hasFrame ? inPhone.device.body.kind : "none"} style={{ ...inPhone.phone, borderRadius: inPhone.hasFrame && "curve" in inPhone.device.body ? inPhone.device.body.curve : undefined, transform: `scale(${inPhone.scale})` }} />}
        {hasPage && place && (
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
            style={{ left: place.left, top: place.top, width: place.width, height: place.height, borderRadius: place.radius, transform: `scale(${place.scale})` }}
          />
        )}
        {inPhone?.hasFrame && inPhone.device.body.kind === "camera" && <div className="phone-camera" style={{ left: inPhone.screen.left + (inPhone.screen.width / 2 - 6.5) * inPhone.scale, top: inPhone.screen.top + 10 * inPhone.scale, transform: `scale(${inPhone.scale})` }} />}
        {inPhone && <p className="phone-size">{inPhone.device.width} × {inPhone.device.height} · {Math.round(inPhone.scale * 100)}%</p>}
        {hasPage && size && place && layer?.({ frame, hasScripts: interactive, loads, scale: place.scale, screen: { x: place.left, y: place.top, width: place.width * place.scale, height: place.height * place.scale }, area: size })}
      </div>
      {children?.(design)}
    </>
  );
}
