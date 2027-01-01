import { Opal } from "./ui/opal.tsx";
import { Fragment, useEffectEvent, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Dialog, focusFirst, Icon } from "./controls.tsx";
import { closeUp, fit, panBy, wheelFactor, zoomTo, type Size, type Zoom } from "./image-zoom.ts";
import { isMac } from "./shortcuts.ts";
import { readPress } from "./ui/resolve.ts";

// React also passes events of a portal to the message or dialog that opened it, where a click could open a comment.
const keep = (event: MouseEvent) => event.stopPropagation();

/** All images that the preview moves between, with the one that it shows. */
export interface Strip {
  label: string;
  images: { name: string; thumbnail: string | undefined }[];
  current: number;
  onShow: (index: number) => void;
}

interface ImageDialogProps {
  name: string;
  /** Without one, only the status shows. */
  address: string | undefined;
  status: string;
  strip?: Strip;
  onClose: () => void;
  /** Buttons for the image that is shown. */
  children?: ReactNode;
}

/** One picture as large as the window allows. With several images, a filmstrip below leads to the others. */
export function ImageDialog({ name, address, status, strip, onClose, children }: ImageDialogProps) {
  const several = strip && strip.images.length > 1 ? strip : undefined;
  // Counts the moves, because only those start over. The place of an image changes when others join before it.
  const [moves, setMoves] = useState(0);
  const show = (index: number) => {
    if (!several?.images[index] || index === several.current) return;
    setMoves((count) => count + 1);
    several.onShow(index);
  };
  return createPortal(
    <div className="file-picture-layer" onMouseDown={keep} onMouseMove={keep} onClick={keep}>
      <Dialog label="Image preview" className={several ? "file-picture with-strip" : "file-picture"} onClose={onClose}>
        <div className="heading">
          <strong>{name}</strong>
          {status && <span role="status">{status}</span>}
          {several && <Steps current={several.current} count={several.images.length} show={show} />}
          <Fragment key={moves}>{children}</Fragment>
        </div>
        <Opal waiting={address === undefined && !status} label="Loading image" />
        {address === undefined ? <div className="missing" /> : <ZoomedPicture key={moves} name={name} address={address} />}
        {several && <Filmstrip {...several} onShow={show} />}
      </Dialog>
    </div>,
    document.body,
  );
}

function Steps({ current, count, show }: { current: number; count: number; show: (index: number) => void }) {
  const press = useEffectEvent((event: KeyboardEvent) => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    const pressed = readPress(event, isMac);
    if (by === undefined || !pressed || pressed.mod || pressed.shift) return;
    event.preventDefault();
    event.stopPropagation();
    show(current + by);
  });
  useLayoutEffect(() => {
    // The focus can be on a button, or nowhere after a click on the picture. Shared shortcuts leave the arrows to a focused button.
    const listen = (event: KeyboardEvent) => press(event);
    window.addEventListener("keydown", listen, true);
    return () => window.removeEventListener("keydown", listen, true);
  }, []);
  return (
    <>
      <button type="button" className="step" aria-label="Previous image" title="Previous image (←)" aria-keyshortcuts="ArrowLeft" disabled={current <= 0} onClick={() => show(current - 1)}><Icon name="back" /></button>
      <span className="count" role="status">{current + 1} of {count}</span>
      <button type="button" className="step" aria-label="Next image" title="Next image (→)" aria-keyshortcuts="ArrowRight" disabled={current >= count - 1} onClick={() => show(current + 1)}><Icon name="next" /></button>
    </>
  );
}

function Filmstrip({ label, images, current, onShow }: Strip) {
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const thumbnail = strip.current!.children[current];
    if (!(thumbnail instanceof HTMLElement)) return;
    // The arrow keys take the focus along.
    if (strip.current!.contains(document.activeElement)) thumbnail.focus({ preventScroll: true });
    thumbnail.scrollIntoView({ block: "nearest", inline: "center" });
  }, [current, images.length]);
  return (
    <div ref={strip} className="filmstrip" role="group" aria-label={label}>
      {images.map(({ name, thumbnail }, index) => (
        <button type="button" key={index} ref={index === current ? focusFirst : undefined} title={name} aria-label={`Show ${name}`} aria-current={index === current} onClick={() => onShow(index)}>
          {thumbnail !== undefined && <img src={thumbnail} alt="" draggable={false} />}
        </button>
      ))}
    </div>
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
