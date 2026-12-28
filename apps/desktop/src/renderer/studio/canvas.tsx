import type { DesignRevision } from "@octave/contracts";
import { useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type PointerEvent, type RefObject } from "react";
import { Icon, Menu } from "../controls.tsx";
import { useCanvasKeys } from "./canvas-keys.ts";
import { cardsWithThumbnail, centerOn, firstLook, fitAll, followLayout, layoutOf, maxScale, panBy, resized, reveal, revealChild, zoomAt, type Camera, type CanvasLayout, type Point, type Rect, type Size } from "./canvas-layout.ts";
import "./canvas.css";
import { FlowStrip } from "./flow-strip.tsx";
import { Preview } from "./preview.tsx";
import { CloseButton, type ScreenProps } from "./studio-parts.tsx";

/** A hand moves a little during a click. */
const dragThreshold = 5;
const zoomStep = 1.25;

interface CanvasProps extends ScreenProps {
  base: DesignRevision;
  wantsFocus: RefObject<boolean>;
  onBack: () => void;
}

function isInside(element: Element, area: Element) {
  const [inner, outer] = [element.getBoundingClientRect(), area.getBoundingClientRect()];
  return inner.left >= outer.left && inner.right <= outer.right && inner.top >= outer.top && inner.bottom <= outer.bottom;
}

/** All revisions of a discussion, and where each one came from. Looking around changes nothing, and a card leads to its exact preview. */
export function Canvas({ discussionId, designs, base: selected, control, disabled, wantsFocus, onBack }: CanvasProps) {
  const { canvases } = control;
  const focus = designs.flows.find(flow => flow.name === control.view(discussionId).flow);
  const layout = useMemo(() => {
    const order = new Map((focus ? [focus] : designs.flows).flatMap(f => f.steps).flatMap(step => step.options.map(r => [r.directionId, step.id] as const)));
    const directions = new Map(designs.directions.map(d => [d.id, d]));
    return layoutOf([...order].map(([id, screen]) => {
      const direction = directions.get(id)!;
      return direction.origin && order.get(direction.origin.directionId) !== screen ? { ...direction, origin: undefined } : direction;
    }));
  }, [designs, focus]);
  const base = layout.cards.has(selected.id) ? selected : focus!.steps[0]!.current;
  /** Undefined only until the pane has been measured, which is before anything is drawn. */
  const [view, setView] = useState<{ camera: Camera; pane: Size; layout: CanvasLayout }>();
  /** A new direction that waits to be shown. Its place is not known until the workspace has it. */
  const [childId, setChildId] = useState<string>();
  const [isPanning, setIsPanning] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const isReturning = useRef(false);
  const drag = useRef<{ pointerId: number; from: Point; last: Point; isMoving: boolean }>(undefined);

  const current = layout.cards.get(base.id)!;
  const move = (change: (camera: Camera, pane: Size) => Camera) => setView((now) => now && { ...now, camera: change(now.camera, now.pane) });

  const measure = useEffectEvent(() => {
    const pane = { width: area.current!.clientWidth, height: area.current!.clientHeight };
    if (pane.width === 0 || pane.height === 0) return;
    setView((now) => {
      const before = now ?? canvases.get(discussionId);
      if (!before) return { camera: firstLook(layout, current, pane), pane, layout };
      let camera = resized(followLayout(before.camera, before.layout, layout, before.pane), layout, before.pane, pane);
      // Made in the preview or by the agent since then.
      if (!before.layout.cards.has(base.id)) camera = reveal(camera, current, pane);
      return { camera: now ? camera : { ...camera, isGliding: false }, pane, layout };
    });
  });
  useLayoutEffect(() => {
    measure();
    const observer = new ResizeObserver(() => measure());
    observer.observe(area.current!);
    return () => observer.disconnect();
  }, []);

  // Something new can move the rows below it.
  if (view && view.layout !== layout) setView({ ...view, camera: followLayout(view.camera, view.layout, layout, view.pane), layout });

  useLayoutEffect(() => {
    if (view) canvases.set(discussionId, view);
  }, [canvases, discussionId, view]);

  const isPlaced = view !== undefined;
  useLayoutEffect(() => {
    if (!isPlaced || !wantsFocus.current) return;
    wantsFocus.current = false;
    if (document.activeElement !== document.body) return;
    // The canvas comes back as it was left, also when the current card is out of sight there.
    const card = area.current!.querySelector<HTMLElement>("[data-current] .card-open")!;
    // Nor does the focus move it. Only someone who tabs on wants to see the whole card.
    isReturning.current = true;
    (isInside(card, area.current!) ? card : toggle.current!).focus();
    isReturning.current = false;
  }, [isPlaced, wantsFocus]);

  const child = designs.find(childId);
  useLayoutEffect(() => {
    if (!child) return;
    setChildId(undefined);
    move((camera, pane) => revealChild(camera, layout.cards.get(child.id)!, layout.cards.get(child.parentId!), pane));
    // The keyboard goes on with the copy, unless the person has gone somewhere else.
    if (area.current!.contains(document.activeElement)) area.current!.querySelector<HTMLElement>(`[data-revision="${CSS.escape(child.id)}"] .card-open`)?.focus();
  }, [child, designs, layout]);

  const zoomFromMiddle = (factor: number) => move((camera, pane) => zoomAt(camera, factor, { x: pane.width / 2, y: pane.height / 2 }, layout, pane));
  const showAll = () => move((_, pane) => ({ ...fitAll(layout, pane), isGliding: true }));
  const showCurrent = () => move((camera, pane) => ({ ...centerOn(camera, current, pane), isGliding: true }));
  useCanvasKeys((command) => {
    if (command === "toggle") onBack();
    else if (command === "fit") showAll();
    else zoomFromMiddle(command === "in" ? zoomStep : 1 / zoomStep);
  });

  // A trackpad sends a pinch as a wheel with Ctrl. React listens in a way that cannot keep the page from zooming.
  const turn = useEffectEvent((event: WheelEvent) => {
    event.preventDefault();
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
    if (!event.ctrlKey) return move((camera, pane) => panBy(camera, -event.deltaX * unit, -event.deltaY * unit, layout, pane));
    const { left, top } = area.current!.getBoundingClientRect();
    // A mouse wheel makes much larger steps than fingers.
    const step = Math.max(-40, Math.min(40, event.deltaY * unit));
    move((camera, pane) => zoomAt(camera, Math.exp(-step / 100), { x: event.clientX - left, y: event.clientY - top }, layout, pane));
  });
  useLayoutEffect(() => {
    const element = area.current!;
    const listen = (event: WheelEvent) => turn(event);
    element.addEventListener("wheel", listen, { passive: false });
    return () => element.removeEventListener("wheel", listen);
  }, []);

  const panProps = {
    onPointerDown: ({ pointerId, isPrimary, button, clientX: x, clientY: y }: PointerEvent) => {
      if (isPrimary && button === 0) drag.current = { pointerId, from: { x, y }, last: { x, y }, isMoving: false };
    },
    onPointerMove: ({ pointerId, buttons, clientX: x, clientY: y }: PointerEvent) => {
      const now = drag.current;
      if (now?.pointerId !== pointerId) return;
      // Released outside of the canvas before the drag had begun.
      if (buttons === 0) return void (drag.current = undefined);
      if (!now.isMoving) {
        if (Math.hypot(x - now.from.x, y - now.from.y) < dragThreshold) return;
        now.isMoving = true;
        area.current!.setPointerCapture(pointerId);
        setIsPanning(true);
      }
      const [dx, dy] = [x - now.last.x, y - now.last.y];
      now.last = { x, y };
      move((camera, pane) => panBy(camera, dx, dy, layout, pane));
    },
    onLostPointerCapture: () => setIsPanning(false),
    // The end of a drag is no click, wherever it ends. A key has no `detail`, and always counts.
    onClickCapture: (event: React.MouseEvent) => {
      const wasDrag = drag.current?.isMoving;
      drag.current = undefined;
      if (wasDrag && event.detail > 0) event.stopPropagation();
    },
  };

  const branch = async (from: DesignRevision) => setChildId((await control.branch(from, true)) ?? undefined);
  /** Only for the keyboard. A pointer is already there. */
  const showFocused = ({ target }: FocusEvent, card: Rect) => {
    if (!isReturning.current && target.matches(":focus-visible")) move((camera, pane) => reveal(camera, card, pane));
  };

  const thumbnails = view ? cardsWithThumbnail(layout, view.camera, view.pane).sort().join("\n") : "";
  // The camera moves many times a second, and none of this depends on it.
  const tree = useMemo(() => {
    const hasThumbnail = new Set(thumbnails.split("\n"));
    return (
      <>
        <svg className="canvas-lines" width={layout.size.width} height={layout.size.height} aria-hidden>
          <marker id="canvas-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto">
            <path d="M1 1 7 4 1 7" />
          </marker>
          {layout.lines.map(({ id, path, isBranch }) => (
            <path key={id} d={path} markerEnd="url(#canvas-arrow)" data-branch={isBranch || undefined} />
          ))}
        </svg>
        <ul aria-label="Designs">
          {[...layout.cards].map(([id, card]) => {
            const revision = designs.find(id)!;
            const label = designs.label(revision);
            const parent = designs.find(revision.parentId ?? undefined);
            const isApproved = designs.approvedIds.has(id);
            // The one before it is what everyone expects, and the line shows it.
            const isUnusual = parent && (parent.directionId !== revision.directionId || parent.number !== revision.number - 1);
            return (
              <li key={id} className="canvas-card" data-revision={id} data-current={revision === base || undefined} aria-label={label} style={{ left: card.x, top: card.y }} onFocus={(event) => showFocused(event, card)}>
                {isUnusual && <span className="card-origin">From {designs.label(parent)}</span>}
                <button type="button" className="card-open" aria-label={`Open ${label}, ${revision.title}${isApproved ? ", approved" : ""}`} title={revision.title} aria-current={revision === base} onClick={() => control.open(revision)}>
                  <span className="thumbnail" inert>
                    {hasThumbnail.has(id) ? <Preview studio={revision.studio} revisionId={id} title="" viewport="desktop" isThumbnail /> : <span className="no-thumbnail">{label}</span>}
                  </span>
                  <span className="card-title">
                    <strong>{label}</strong> {revision.title}
                  </span>
                </button>
                <div className="card-actions">
                  {isApproved && (
                    <span className="card-approved">
                      <Icon name="check" /> Approved
                    </span>
                  )}
                  {/* The second click of a double click would make a second copy. */}
                  <button type="button" className="quiet card-branch" disabled={disabled} title={`Start another direction from ${label}`} onClick={({ detail }) => detail < 2 && void branch(revision)}>
                    <Icon name="plus" /> Branch {label}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </>
    );
    // The handlers only pass on what is listed here, so older ones do the same.
  }, [designs, layout, base, control, disabled, thumbnails]);

  const { camera } = view ?? {};
  const count = designs.directions.length;
  return (
    <>
      <header>
        <h2>Canvas</h2>
        <small className="canvas-count">{count === 1 ? "1 direction" : `${count} directions`}</small>
        <Menu label="Add a design" className="quiet" icon={<Icon name="plus" />}>
          <button type="button" disabled={disabled} onClick={() => void control.ask(discussionId, { type: "directions" })}>
            Ask for three directions
          </button>
          <button type="button" disabled={disabled} onClick={() => control.startPaste(discussionId)}>
            Paste HTML…
          </button>
        </Menu>
        <button ref={toggle} type="button" className="outline canvas-toggle" aria-label="Back to preview" aria-keyshortcuts="V" title="Back to preview (V)" onClick={onBack}>
          <Icon name="studio" /> <span>Preview</span> <kbd>V</kbd>
        </button>
        <CloseButton discussionId={discussionId} control={control} />
      </header>
      <FlowStrip designs={designs} discussionId={discussionId} control={control} disabled={disabled} base={base} focus={focus?.name} />
      <div ref={area} className="canvas" role="group" aria-label="Canvas" data-panning={isPanning || undefined} {...panProps}>
        <div className="canvas-tree" data-gliding={camera?.isGliding || undefined} style={camera ? { transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})` } : { visibility: "hidden" }}>
          {tree}
        </div>
      </div>
      <footer className="canvas-controls">
        <small>Drag to move · Pinch to zoom</small>
        <button type="button" className="quiet" title={`Go to ${designs.label(base)}, which the next change starts from`} onClick={showCurrent}>
          Current
        </button>
        <button type="button" className="quiet" aria-keyshortcuts="0" title="Show all directions (0)" onClick={showAll}>
          Fit all <kbd>0</kbd>
        </button>
        <button type="button" className="quiet" aria-label="Zoom out" aria-keyshortcuts="-" title="Zoom out (-)" onClick={() => zoomFromMiddle(1 / zoomStep)}>
          −
        </button>
        <output aria-label="Zoom">{Math.round((camera?.scale ?? 1) * 100)}%</output>
        <button type="button" className="quiet" aria-label="Zoom in" aria-keyshortcuts="+" title="Zoom in (+)" aria-disabled={camera?.scale === maxScale} onClick={() => zoomFromMiddle(zoomStep)}>
          +
        </button>
      </footer>
    </>
  );
}
