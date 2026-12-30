import type { DesignRevision } from "@octave/contracts";
import { useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type RefObject } from "react";
import { Icon, Menu } from "../controls.tsx";
import { Select } from "../select.tsx";
import { useCanvasKeys } from "./canvas-keys.ts";
import { cardsWithThumbnail, fitAll, maxScale, nextCamera, panBy, reveal, revealChild, zoomAt, type Camera, type CanvasMemory, type Point, type Size } from "./canvas-layout.ts";
import "./canvas.css";
import { findPlace, HandoffPreview, StepPreview, type PreviewPlace } from "./flow-dialogs.tsx";
import { historyKey, layoutFlows, stepKey } from "./flow-layout.ts";
import { FlowLane, type FlowActions } from "./flow-parts.tsx";
import { CloseButton, type ScreenProps } from "./studio-parts.tsx";

/** A hand moves a little during a click. */
const dragThreshold = 5;
const zoomStep = 1.2;
const nothing: readonly string[] = [];

interface CanvasProps extends ScreenProps {
  title: string;
  base: DesignRevision;
  /** What someone chose, which the next message is about. */
  selected: DesignRevision | undefined;
  wantsFocus: RefObject<boolean>;
  onBack: () => void;
}

function isInside(element: Element, area: Element) {
  const [inner, outer] = [element.getBoundingClientRect(), area.getBoundingClientRect()];
  return inner.left >= outer.left && inner.right <= outer.right && inner.top >= outer.top && inner.bottom <= outer.bottom;
}

/** A menu of a card is part of the card, but it does not lie on the canvas. */
const isOverCanvas = (target: EventTarget | null) => target instanceof Element && target.closest("[popover]") !== null;

/** All flows of a discussion with the pictures of their screens. Looking around changes nothing, and neither does a preview. */
export function Canvas({ discussionId, title, designs, base, selected, control, disabled, wantsFocus, onBack }: CanvasProps) {
  const { canvases } = control;
  const { flow, horizontal = true, openHistories = nothing } = control.view(discussionId);
  const focus = designs.flows.find(({ name }) => name === flow)?.name;
  /** Unknown until the pane has been measured, which is before anything is drawn. */
  const [pane, setPane] = useState<Size>();
  const layout = useMemo(() => layoutFlows(designs.flows, { horizontal, open: new Set(openHistories), focus }), [designs, horizontal, openHistories, focus]);
  const [view, setView] = useState<CanvasMemory>();
  /** A new direction that waits to be shown. Its place is not known until the workspace has it. */
  const [child, setChild] = useState<{ id: string; flow: string; screenId: string }>();
  const [isPanning, setIsPanning] = useState(false);
  const [previewed, setPreviewed] = useState<PreviewPlace>();
  const [isReviewing, setIsReviewing] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const isReturning = useRef(false);
  const drag = useRef<{ pointerId: number; from: Point; last: Point; isMoving: boolean }>(undefined);

  /** Where a design stands, in the flow before its history. */
  const placeOf = (revision: DesignRevision | undefined) => {
    const steps = layout.flows.flatMap(({ steps }) => steps);
    return steps.find((step) => step.revision === revision)?.key ?? steps.flatMap(({ history }) => history?.entries ?? []).find((entry) => entry.revision === revision)?.key;
  };
  const move = (change: (camera: Camera, pane: Size) => Camera) => setView((now) => now && { ...now, camera: change(now.camera, now.pane) });

  const measure = useEffectEvent(() => {
    const { clientWidth: width, clientHeight: height } = area.current!;
    if (width > 0 && height > 0) setPane((now) => (now?.width === width && now.height === height ? now : { width, height }));
  });
  useLayoutEffect(() => {
    measure();
    const observer = new ResizeObserver(() => measure());
    observer.observe(area.current!);
    return () => observer.disconnect();
  }, []);

  // The camera follows whatever changed, before anything is drawn.
  if (pane && (view?.layout !== layout || view.pane !== pane)) {
    const before = view ?? canvases.get(discussionId);
    let camera = nextCamera(before, layout, pane);
    const place = placeOf(selected);
    // Made in the preview or by the agent since then, or chosen before the canvas was ever open.
    if (!view && place && !before?.layout.cards.has(place)) camera = reveal(camera, layout.cards.get(place)!, pane);
    setView({ camera: view ? camera : { ...camera, isGliding: false }, pane, layout });
  }

  useLayoutEffect(() => {
    if (view) canvases.set(discussionId, view);
  }, [canvases, discussionId, view]);

  const isPlaced = view !== undefined;
  useLayoutEffect(() => {
    if (!isPlaced || !wantsFocus.current) return;
    wantsFocus.current = false;
    if (document.activeElement !== document.body) return;
    // The canvas comes back as it was left, also when the current card is out of sight there or in a closed history.
    const place = placeOf(base);
    const card = place && area.current!.querySelector<HTMLElement>(`[data-place="${CSS.escape(place)}"] .card-open`);
    // Nor does the focus move it. Only someone who tabs on wants to see the whole card.
    isReturning.current = true;
    (card && isInside(card, area.current!) ? card : toggle.current!).focus();
    isReturning.current = false;
  }, [isPlaced, wantsFocus]);

  useLayoutEffect(() => {
    if (!child) return;
    const [key, source] = [historyKey(child.flow, child.screenId, child.id), stepKey(child.flow, child.screenId)];
    const card = view?.layout.cards.get(key);
    if (!card) return;
    setChild(undefined);
    move((camera, pane) => revealChild(camera, card, view!.layout.cards.get(source), pane));
    // The keyboard goes on with the copy, unless the person has gone somewhere else.
    if (area.current!.contains(document.activeElement) || document.activeElement === document.body) area.current!.querySelector<HTMLElement>(`[data-place="${CSS.escape(key)}"] .card-open`)?.focus();
  }, [child, view]);

  const zoomFromMiddle = (factor: number) => move((camera, pane) => zoomAt(camera, factor, { x: pane.width / 2, y: pane.height / 2 }, layout, pane));
  const showAll = () => move((_, pane) => ({ ...fitAll(layout, pane), isGliding: true }));
  useCanvasKeys((command) => {
    if (command === "toggle") onBack();
    else if (command === "fit") showAll();
    else zoomFromMiddle(command === "in" ? zoomStep : 1 / zoomStep);
  });

  // A trackpad sends a pinch as a wheel with Ctrl. React listens in a way that cannot keep the page from zooming.
  const turn = useEffectEvent((event: WheelEvent) => {
    if (isOverCanvas(event.target)) return;
    event.preventDefault();
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
    if (!event.ctrlKey && !event.metaKey) return move((camera, pane) => panBy(camera, -event.deltaX * unit, -event.deltaY * unit, layout, pane));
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
    onPointerDown: ({ pointerId, isPrimary, button, clientX: x, clientY: y, target }: PointerEvent) => {
      if (isPrimary && button === 0 && !isOverCanvas(target)) drag.current = { pointerId, from: { x, y }, last: { x, y }, isMoving: false };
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

  const withHistory = designs.flows.filter(({ name }) => !focus || name === focus).flatMap(({ name, steps }) => steps.filter(({ options }) => options.length > 1).map(({ id }) => stepKey(name, id)));
  const isHistoryOpen = withHistory.some((key) => openHistories.includes(key));
  const toggleAll = () => control.setHistories(discussionId, (open) => (isHistoryOpen ? open.filter((key) => !withHistory.includes(key)) : [...open, ...withHistory]));

  const openPreview = (flow: string, screenId: string, revision: DesignRevision) => {
    control.select(revision);
    setPreviewed({ flow, screenId, revisionId: revision.id });
  };
  const actions: FlowActions = {
    preview: openPreview,
    focus: (name) => control.focusFlow(discussionId, name),
    toggleHistory: (key) => control.setHistories(discussionId, (open) => (open.includes(key) ? open.filter((other) => other !== key) : [...open, key])),
    branch: async (name, { key, step }) => {
      const id = await control.branch(step.current, true);
      if (!id) return;
      control.setHistories(discussionId, (open) => (open.includes(key) ? open : [...open, key]));
      setChild({ id, flow: name, screenId: step.id });
    },
    /** Only for the keyboard. A pointer is already there. */
    reveal: (target, card) => {
      if (!isReturning.current && target.matches(":focus-visible")) move((camera, pane) => reveal(camera, card, pane));
    },
  };

  const pictures = view ? JSON.stringify(cardsWithThumbnail(layout, view.camera, view.pane).sort()) : "[]";
  // The camera moves many times a second, and none of this depends on it.
  const lanes = useMemo(() => {
    const shown = new Set(JSON.parse(pictures) as string[]);
    return layout.flows.map((placed) => <FlowLane key={placed.name} flow={placed} designs={designs} control={control} disabled={disabled} actions={actions} isFocused={focus !== undefined} selected={selected} pictures={shown} />);
    // The actions only pass on what is listed here, so older ones do the same.
  }, [designs, layout, selected, control, disabled, pictures, focus, openHistories]);

  const all = designs.screens.flatMap(({ options }) => options);
  const [total, asideCount] = [all.length, all.filter(({ isSetAside }) => isSetAside).length];
  const place = findPlace(designs, previewed);
  const { camera } = view ?? {};
  return (
    <>
      <header className="canvas-header">
        <h2 title={title}>Canvas <small>/ {title}</small></h2>
        {asideCount > 0 && <small className="aside-count">{total - asideCount} in consideration · {asideCount} set aside</small>}
        <div className="flow-direction" role="group" aria-label="Flow direction">
          <button type="button" aria-pressed={horizontal} onClick={() => control.setHorizontal(discussionId, true)}>→ Horizontal</button>
          <button type="button" aria-pressed={!horizontal} onClick={() => control.setHorizontal(discussionId, false)}>↓ Vertical</button>
        </div>
        {designs.flows.length > 1 && (
          <div className="flow-choice">
            <Select label="Focus flow" compact={{}} value={focus ?? ""} options={[{ value: "", label: "All flows" }, ...designs.flows.map(({ name }) => ({ value: name, label: name }))]} onChange={(name) => control.focusFlow(discussionId, name || undefined)} />
          </div>
        )}
        <button type="button" className="outline" aria-pressed={isHistoryOpen} disabled={withHistory.length === 0} title={withHistory.length === 0 ? "No screen has other designs yet" : "Revisions and alternatives beneath their screens"} onClick={toggleAll}>
          {isHistoryOpen ? "Hide" : "Show"} history
        </button>
        <button ref={toggle} type="button" className="outline canvas-toggle" aria-label="Preview" aria-keyshortcuts="V" title={`Preview ${designs.label(base)} in the whole pane (V)`} onClick={onBack}>
          Preview ↗
        </button>
        <Menu label="Add a design" className="quiet" icon={<Icon name="plus" />}>
          <button type="button" disabled={disabled} onClick={() => void control.ask(discussionId, { type: "directions" })}>
            Ask for three directions
          </button>
          <button type="button" disabled={disabled} onClick={() => control.startPaste(discussionId)}>
            Paste HTML…
          </button>
        </Menu>
        <CloseButton discussionId={discussionId} control={control} />
      </header>
      <div ref={area} className="canvas" role="group" aria-label="Canvas" data-panning={isPanning || undefined} data-vertical={!horizontal || undefined} style={camera && { backgroundPosition: `${camera.x}px ${camera.y}px` }} {...panProps}>
        <div className="canvas-tree" data-gliding={camera?.isGliding || undefined} style={camera ? { transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})` } : { visibility: "hidden" }}>
          {lanes}
        </div>
      </div>
      {place && <StepPreview {...place} designs={designs} control={control} disabled={disabled} onMove={(screenId, revision) => openPreview(previewed!.flow, screenId, revision)} onFull={() => control.open(place.revision)} onClose={() => setPreviewed(undefined)} />}
      {isReviewing && (
        <HandoffPreview designs={designs} onClose={() => setIsReviewing(false)} onOpen={(name, screenId, revision) => {
          setIsReviewing(false);
          openPreview(name, screenId, revision);
        }} />
      )}
      <footer className="canvas-controls">
        <button type="button" className="outline handoff-count" title="What Handoff takes along" onClick={() => setIsReviewing(true)}>
          Handoff · {designs.approved.length} of {designs.screens.length} {designs.screens.length === 1 ? "screen" : "screens"} ↗
        </button>
        <button type="button" className="outline" aria-keyshortcuts="0" title="Show everything (0)" onClick={showAll}>
          Fit all
        </button>
        <button type="button" className="outline" aria-label="Zoom out" aria-keyshortcuts="-" title="Zoom out (-)" onClick={() => zoomFromMiddle(1 / zoomStep)}>
          <Icon name="minus" />
        </button>
        <output aria-label="Zoom">{Math.round((camera?.scale ?? 1) * 100)}%</output>
        <button type="button" className="outline" aria-label="Zoom in" aria-keyshortcuts="+" title="Zoom in (+)" aria-disabled={camera?.scale === maxScale} onClick={() => zoomFromMiddle(zoomStep)}>
          <Icon name="plus" />
        </button>
      </footer>
    </>
  );
}
