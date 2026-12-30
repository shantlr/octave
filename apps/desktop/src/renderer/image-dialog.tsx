import { useEffectEvent, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Dialog } from "./controls.tsx";
import { closeUp, fit, panBy, wheelFactor, zoomTo, type Size, type Zoom } from "./image-zoom.ts";

// React also passes events of a portal to the message or dialog that opened it, where a click could open a comment.
const keep = (event: MouseEvent) => event.stopPropagation();

/** One picture as large as the window allows. Without an address, only the status shows. */
export function ImageDialog({ name, address, status, onClose, children }: { name: string; address: string | undefined; status: string; onClose: () => void; children?: ReactNode }) {
  return createPortal(
    <div className="file-picture-layer" onMouseDown={keep} onMouseMove={keep} onClick={keep}>
      <Dialog label="Image preview" className="file-picture" onClose={onClose}>
        <div className="heading">
          <strong>{name}</strong>
          {status && <span role="status">{status}</span>}
          {children}
        </div>
        {address === undefined ? <div className="missing" /> : <ZoomedPicture name={name} address={address} />}
      </Dialog>
    </div>,
    document.body,
  );
}

/** Fits at first. The wheel and a pinch enlarge it around the pointer, and then it can be dragged. */
function ZoomedPicture({ name, address }: { name: string; address: string }) {
  const area = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLImageElement>(null);
  const drag = useRef<{ pointerId: number; x: number; y: number }>(undefined);
  const wasClicked = useRef(false);
  const [zoom, setZoom] = useState(fit);
  const [isDragging, setIsDragging] = useState(false);

  const change = (next: (zoom: Zoom, picture: Size, area: Size) => Zoom) => {
    const { clientWidth: width, clientHeight: height } = area.current!;
    const { naturalWidth, naturalHeight } = picture.current!;
    const room = { width, height };
    // An SVG does not need to have a size. Then it fills the area.
    const size = naturalWidth && naturalHeight ? { width: naturalWidth, height: naturalHeight } : room;
    setZoom((current) => next(current, size, room));
  };
  const fromMiddle = ({ clientX, clientY }: { clientX: number; clientY: number }) => {
    const { left, top, width, height } = area.current!.getBoundingClientRect();
    return { x: clientX - left - width / 2, y: clientY - top - height / 2 };
  };

  const turn = useEffectEvent((event: WheelEvent) => {
    event.preventDefault();
    const at = fromMiddle(event);
    const factor = wheelFactor(event);
    change((current, size, room) => zoomTo(current, current.scale * factor, at, size, room));
  });
  const resize = useEffectEvent(() => change((current, size, room) => panBy(current, 0, 0, size, room)));
  useLayoutEffect(() => {
    const element = area.current!;
    // React listens in a way that cannot keep the page from scrolling.
    const listen = (event: WheelEvent) => turn(event);
    element.addEventListener("wheel", listen, { passive: false });
    const observer = new ResizeObserver(() => resize());
    observer.observe(element);
    return () => {
      element.removeEventListener("wheel", listen);
      observer.disconnect();
    };
  }, []);

  const isEnlarged = zoom.scale > 1;
  return (
    <div
      ref={area}
      className="picture"
      data-hand={isEnlarged ? (isDragging ? "closed" : "open") : undefined}
      onPointerDown={({ pointerId, isPrimary, button, clientX: x, clientY: y }: PointerEvent) => {
        if (!isEnlarged || !isPrimary || button !== 0) return;
        area.current!.setPointerCapture(pointerId);
        drag.current = { pointerId, x, y };
        setIsDragging(true);
      }}
      onPointerMove={({ pointerId, clientX: x, clientY: y }: PointerEvent) => {
        const last = drag.current;
        if (last?.pointerId !== pointerId) return;
        drag.current = { pointerId, x, y };
        change((current, size, room) => panBy(current, x - last.x, y - last.y, size, room));
      }}
      // Also after a release outside of the window, or when the system takes the pointer away.
      onLostPointerCapture={() => {
        drag.current = undefined;
        setIsDragging(false);
      }}
      onClick={({ detail }) => { if (detail === 1) wasClicked.current = true; }}
      onDoubleClick={(event) => {
        // The first click of the two can be the one that opened the preview.
        if (!wasClicked.current) return;
        const at = fromMiddle(event);
        change((current, size, room) => zoomTo(current, current.scale > 1 ? 1 : closeUp, at, size, room));
      }}
    >
      <img
        ref={picture}
        src={address}
        alt={name}
        draggable={false}
        style={{ transform: isEnlarged ? `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})` : undefined }}
        // Another picture starts at fit, too.
        onLoad={() => setZoom(fit)}
      />
    </div>
  );
}
