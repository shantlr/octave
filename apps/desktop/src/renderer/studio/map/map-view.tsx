import { isWholeScreen, marksOf, targetName, wholeScreen, type DesignComment, type DesignRevision, type MapSpot, type OutlineBox } from "@octave/contracts";
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { useShortcuts } from "../../ui/keys.ts";
import { CommentLayer, NoteEditor, type FrameView } from "../comment-layer.tsx";
import { mapBindings } from "./map-keys.ts";
import type { ScreenProps } from "../studio-parts.tsx";
import { receiversOf } from "../../conversation/threads.ts";
import { useWorkspaceStore } from "../../workspace.ts";
import { CameraStore, useCamera } from "./camera-store.ts";
import { HandoffPreview } from "./handoff-preview.tsx";
import type { LiveFrame } from "./live-page.tsx";
import { MapCamera } from "./map-camera.ts";
import { MapHeader, ZoomControls } from "./map-header.tsx";
import { levelOf, placeLink, scales, versionTop, type Camera, type Layout, type Level, type Point, type Size } from "./map-layout.ts";
import { mapOf, versionsOf, type MapModel, type MapScreen } from "./map-model.ts";
import { usePicture } from "./pictures.ts";
import { QuestionDividers } from "./question-dividers.tsx";
import { ReviewPanel } from "./review-panel.tsx";
import { useQuestions, changeCount } from "../questions.tsx";
import { firstQuestion, pageOf, wordsOf } from "./review-items.ts";
import { FlowName, hasContext, ScreenNode, type MapActions, type NodePin, type NodeTour } from "./screen-node.tsx";
import { useReview } from "./use-review.ts";
import type { NotePlace } from "./use-stop-notes.ts";
import "./map.css";
import "./review.css";

/** A hand moves a little during a click. */
const dragThreshold = 5;
/** Pages that stay loaded after someone moved on, with whatever was done in them. */
const maxRecent = 3;
/** Further out than this, nobody can hit a part of a page. */
const nearEnough = 0.3;
/** A pointer that only passes over a screen starts nothing. */
const hoverTime = 120;
const nothing: readonly string[] = [];

interface MapViewProps extends Omit<ScreenProps, "base"> {
  comments: DesignComment[];
  /** One screen fills the Studio meanwhile. The map stays as it is behind it. */
  isHidden: boolean;
  wantsFocus: RefObject<boolean>;
  onSend: () => void;
  /** Lies over the map. */
  children: ReactNode;
}

interface Hit {
  screen: MapScreen;
  revision: DesignRevision | undefined;
  /** In the pixels of the page. */
  at: Point;
}

/** Every screen of the feature in its flows, and a review of what is new. */
export function MapView({ discussionId, designs, control, waiting: unsent, disabled, comments, isHidden, wantsFocus, onSend, children }: MapViewProps) {
  const view = control.view(discussionId);
  const { opened = nothing, flow: chosenFlow, answers = {}, picks = {}, drafts = {} } = view;
  const model = mapOf(designs, view);
  const flow = model.lanes.some(({ name, isFlow }) => isFlow && name === chosenFlow) ? chosenFlow : undefined;
  const root = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const [store] = useState(() => new CameraStore());
  const [size, setSize] = useState<Size>();
  const [isPanning, setIsPanning] = useState(false);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const modelNow = useRef(model);
  modelNow.current = model;

  const paint = ({ x, y, scale }: Camera, layout: Layout) => {
    const element = world.current;
    if (!element || !pane.current) return;
    const { current: now } = modelNow;
    element.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    element.style.setProperty("--s", String(scale));
    element.dataset["level"] = levelOf(scale);
    for (const [name, limit] of [["data-tiny", scales.tiny], ["data-small", scales.small], ["data-bare", scales.bare]] as const) element.toggleAttribute(name, scale < limit);
    for (const node of element.querySelectorAll<HTMLElement>(":scope > .node")) {
      const place = layout.at.get(node.dataset["screen"]!);
      if (!place) continue;
      node.style.transform = `translate(${place.x}px, ${place.y}px)`;
      const wide = layout.wide.get(node.dataset["screen"]!);
      node.toggleAttribute("data-wide", wide !== undefined);
      if (wide !== undefined) node.style.setProperty("--wide", `${wide}px`);
    }
    for (const lane of element.querySelectorAll<HTMLElement>(":scope > .lane")) {
      const index = Number(lane.dataset["lane"]);
      const { start, column } = now.lanes[index]!;
      const height = now.find(start)?.size.height ?? 0;
      lane.style.left = `${layout.columns[column] ?? 0}px`;
      lane.style.top = `${layout.lanes[index]! + height / 2}px`;
    }
    const ways = element.querySelectorAll<SVGPathElement>(".way");
    element.querySelectorAll<HTMLElement>(":scope > .link").forEach((label, index) => {
      const link = now.links[index];
      if (!link) return;
      const placed = placeLink(link, now, layout);
      ways[index]!.setAttribute("d", placed.path);
      label.style.left = `${placed.label.x}px`;
      label.style.top = `${placed.label.y}px`;
      label.style.maxWidth = `${placed.width - 12 / scale}px`;
      label.toggleAttribute("data-beside", placed.isBeside);
    });
    pane.current.style.backgroundPosition = `${x}px ${y}px`;
    store.set({ x, y, scale });
  };
  const paintNow = useRef(paint);
  paintNow.current = paint;
  const camera = useRef<MapCamera>(undefined as unknown as MapCamera);
  camera.current ??= new MapCamera({ paint: (...all) => paintNow.current(...all), isStill: () => matchMedia("(prefers-reduced-motion: reduce)").matches });
  /** Moves that wait until the map has what they are about. */
  const moves = useRef<((map: MapCamera) => void)[]>([]);
  const [, setMoves] = useState(0);
  const after = (move: (map: MapCamera) => void) => {
    moves.current.push(move);
    setMoves((count) => count + 1);
  };

  const review = useReview({ discussionId, designs, model, view, control, camera, after });
  const { items, tour, screen: stopScreen, isAtStop, current, used, focusedScreen } = review;
  const words = new Map(items.flatMap((item) => {
    const told = wordsOf(item);
    // The label beside the name already says that something is new.
    const isTold = item.fresh.length === 0 || item.fresh.some(({ named }) => named.length > 0);
    return told && isTold ? [[item.screenId, told] as const] : [];
  }));
  const wordList = JSON.stringify([...words]);
  const options = useMemo(() => ({ words: new Map(JSON.parse(wordList) as [string, [string, string]][]), opened: new Set(opened) }), [wordList, opened]);

  const measure = useEffectEvent(() => {
    const { clientWidth: width, clientHeight: height } = pane.current!;
    // Behind the focused mode, it has no size at all.
    if (width > 0 && height > 0) setSize((now) => (now?.width === width && now.height === height ? now : { width, height }));
  });
  useLayoutEffect(() => {
    measure();
    const observer = new ResizeObserver(() => measure());
    observer.observe(pane.current!);
    return () => observer.disconnect();
  }, []);
  // New elements have no place yet, so this follows each time that anything was drawn.
  useLayoutEffect(() => {
    if (!size) return;
    camera.current.update(model, options, size, control.cameras.get(discussionId));
    // Behind the focused mode nobody would see where it went.
    if (isHidden) return;
    const waiting = moves.current;
    moves.current = [];
    for (const move of waiting) move(camera.current);
    control.cameras.set(discussionId, camera.current.memory);
  });
  useEffect(() => {
    const map = camera.current;
    const { cameras } = control;
    return () => {
      map.stop();
      if (map.pane.width > 0) cameras.set(discussionId, map.memory);
    };
  }, []);

  // A screen that was asked for from the conversation, or the question that the Studio opens with.
  const { wanted } = control;
  useEffect(() => {
    if (wanted?.discussionId !== discussionId || isHidden) return;
    control.clearWanted();
    if (wanted.opensWith === "question") return review.start(wanted.screenId);
    if (!wanted.isAside) return review.focusOn(wanted.screenId, wanted.revisionId, wanted.opensWith === "screen");
    if (tour) return review.aimAgain();
    control.update(discussionId, () => ({ focus: undefined }));
    after((map) => map.showFoot(wanted.screenId));
  }, [wanted, isHidden]);

  // Pages that run: the one that is used, the last ones before it, and in comment mode the one under the pointer.
  const isCommenting = control.comments.isOn(discussionId) && !disabled && !isHidden;
  const [recent, setRecent] = useState<readonly string[]>(nothing);
  const [pointed, setPointed] = useState<string>();
  const [lives, setLives] = useState<Readonly<Record<string, LiveFrame | undefined>>>({});
  const usedId = used?.id;
  useEffect(() => {
    if (usedId !== undefined) setRecent((now) => (now[0] === usedId ? now : [usedId, ...now.filter((id) => id !== usedId)].slice(0, maxRecent + 1)));
  }, [usedId]);
  const running = new Set([...(usedId === undefined ? [] : [usedId]), ...recent, ...(isCommenting && pointed !== undefined ? [pointed] : [])]);

  const roam = () => {
    review.roam();
  };
  const zoom = (factor: number, at?: Point) => {
    roam();
    camera.current.zoom(factor, at);
    if (factor < 1 && camera.current.target.scale < nearEnough) review.release();
  };
  const pan = (dx: number, dy: number) => {
    roam();
    camera.current.pan(dx, dy);
  };
  const showFlow = (name: string | undefined) => {
    if (tour?.isAuto) review.release();
    else roam();
    control.update(discussionId, () => ({ flow: name, focus: undefined }));
    after((map) => map.fit(name));
  };
  const openFocused = (revision: DesignRevision) => {
    void control.comments.keep(discussionId);
    control.showRevision(revision);
  };
  const setAside = (screen: MapScreen, revision: DesignRevision, isSetAside: boolean) => {
    control.update(discussionId, ({ unfolded, picks }) => ({ unfolded: { ...unfolded, [screen.id]: undefined }, picks: { ...picks, [screen.id]: undefined } }));
    return control.setAside(revision, isSetAside).then(() => after((map) => {
      if (isAtStop) review.aimAgain();
      else if (!map.isVisible(screen.id)) map.show(screen.id);
    }));
  };
  const planComment = (screen: MapScreen) => {
    const place = noteFor(screen);
    if (!place) return;
    control.comments.setOn(discussionId, true);
    void control.comments.comment(place.revision, place.spot ?? wholeScreen);
  };

  const actionsNow = {
    focus: review.focusOn,
    open: openFocused,
    review: (id: string) => {
      const at = tour?.stops.indexOf(id) ?? -1;
      if (at >= 0) review.go(at);
      else if (!tour && items.some(({ screenId }) => screenId === id)) review.start(id);
      else review.focusOn(id);
    },
    showFlow: (name: string) => showFlow(flow === name ? undefined : name),
    unfold: (id: string, revision: DesignRevision | undefined) => {
      control.update(discussionId, ({ unfolded }) => ({ unfolded: { ...unfolded, [id]: revision?.id } }));
      if (revision) control.want(discussionId, id, revision.id);
      else if (view.focus?.screenId === id) control.update(discussionId, () => ({ focus: undefined }));
    },
    toggleAside: (id: string) => control.update(discussionId, ({ opened = nothing }) => ({ opened: opened.includes(id) ? opened.filter((other) => other !== id) : [...opened, id] })),
    setAside,
    draft: ({ id, name }: MapScreen) => control.update(discussionId, ({ drafts = {} }) => ({ drafts: { ...drafts, [id]: drafts[id] ? undefined : name } })),
    comment: planComment,
    loaded: (id: string, live: LiveFrame | undefined) => setLives((now) => (now[id] === live ? now : { ...now, [id]: live })),
    wheel: ({ x, y, dx, dy, isZoom }, frame) => {
      const [box, outer] = [frame.getBoundingClientRect(), pane.current!.getBoundingClientRect()];
      const { scale } = camera.current.shown;
      if (isZoom) zoom(Math.exp(-Math.max(-40, Math.min(40, dy)) / 100), { x: box.x - outer.x + x * scale, y: box.y - outer.y + y * scale });
      else pan(-dx, -dy);
    },
    goTo: (folder: string) => {
      const next = model.inFolder(folder);
      if (next && !isCommenting) review.focusOn(next.id);
    },
  } satisfies MapActions;
  const latest = useRef<MapActions>(actionsNow);
  latest.current = actionsNow;
  const [actions] = useState((): MapActions => ({
    focus: (...all) => latest.current.focus(...all), open: (...all) => latest.current.open(...all), review: (...all) => latest.current.review(...all), showFlow: (...all) => latest.current.showFlow(...all), unfold: (...all) => latest.current.unfold(...all), toggleAside: (...all) => latest.current.toggleAside(...all),
    setAside: (...all) => latest.current.setAside(...all), draft: (...all) => latest.current.draft(...all), comment: (...all) => latest.current.comment(...all), loaded: (...all) => latest.current.loaded(...all), wheel: (...all) => latest.current.wheel(...all), goTo: (...all) => latest.current.goTo(...all),
  }));

  // Notes and comments.
  /** Where words about a screen as a whole belong. A planned one has no page, so they stay with a mockup near it. */
  const noteFor = (screen: MapScreen): NotePlace | undefined => {
    if (screen.main && !screen.planned) return { discussionId, screenId: screen.id, revision: screen.main };
    const near = nearestDesigned(screen);
    return near && { discussionId, screenId: screen.id, revision: near.main!, spot: { spot: "planned", name: screen.name, ...offset(near, screen) } };
  };
  const placeOf = (id: string) => (camera.current.isReady ? camera.current.layoutAt(camera.current.shown.scale).at.get(id) : undefined) ?? { x: 0, y: 0 };
  const nearestDesigned = (screen: MapScreen) => {
    const own = placeOf(screen.id);
    const distance = (other: MapScreen) => Math.hypot(placeOf(other.id).x - own.x, placeOf(other.id).y - own.y);
    return model.screens.filter(({ main }) => main).sort((a, b) => distance(a) - distance(b))[0];
  };
  const offset = (from: MapScreen, to: MapScreen, { x, y }: Point = { x: 16, y: 0 }) => ({ x: Math.round(placeOf(to.id).x - placeOf(from.id).x + x), y: Math.round(placeOf(to.id).y - placeOf(from.id).y + y) });

  const waiting = comments.filter((comment) => designs.find(comment.revisionId) !== undefined);
  const numbers = new Map(waiting.map(({ id }, index) => [id, index + 1]));
  const note = control.comments.note(discussionId);
  const isOnPage = ({ target }: Pick<DesignComment, "target">) => !("spot" in target) && !isWholeScreen(target);
  /** A note about a place that is no part of a page. */
  const mapNote = isCommenting && note && (note.marks.length > 0 ? note.marks.some((mark) => "spot" in mark || ("selector" in mark && isWholeScreen(mark))) : !isOnPage(note.comment)) ? note : undefined;
  const layerRevision = designs.find(note && !mapNote ? note.comment.revisionId : pointed) ?? current ?? model.screens.find(({ main }) => main)?.main;
  const layerScreen = model.screenOf(layerRevision?.id);

  /** What lies under the pointer, also while the comment layer covers it. */
  const hitAt = ({ clientX, clientY }: { clientX: number; clientY: number }): { hit?: Hit; button?: HTMLElement; link?: number } => {
    for (const element of document.elementsFromPoint(clientX, clientY)) {
      if (!world.current!.contains(element) || element === world.current) continue;
      const link = element.closest<HTMLElement>(".link");
      if (link) return { link: [...world.current!.querySelectorAll(":scope > .link")].indexOf(link) };
      const button = element.closest<HTMLElement>("button:not(.hit)");
      if (button) return { button };
      const screen = model.find(element.closest<HTMLElement>(".node")?.dataset["screen"]);
      const card = element.closest<HTMLElement>("[data-revision], [data-planned]");
      if (!screen || !card) continue;
      const box = card.getBoundingClientRect();
      const { scale } = camera.current.shown;
      return { hit: { screen, revision: designs.find(card.dataset["revision"]), at: { x: (clientX - box.x) / scale, y: (clientY - box.y) / scale } } };
    }
    return {};
  };
  const isNear = (revision: DesignRevision) => camera.current.shown.scale >= nearEnough || revision.id === used?.id;
  const [clicked, setClicked] = useState<{ revisionId: string; x: number; y: number }>();
  const hover = useRef(0);
  /** Whether the comment layer has this pointer. */
  const pointAt = (event: { clientX: number; clientY: number }) => {
    const { hit } = hitAt(event);
    clearTimeout(hover.current);
    if (!hit?.revision || !isNear(hit.revision)) return false;
    const { id } = hit.revision;
    if (id === layerRevision?.id && running.has(id)) return true;
    hover.current = window.setTimeout(() => setPointed(id), hoverTime);
    return false;
  };
  const commentAt = (event: MouseEvent) => {
    const { hit, button, link } = hitAt(event);
    if (button) return button.click();
    if (link !== undefined) {
      const { from, to, text } = model.links[link]!;
      const target = model.find(to)?.main ? model.find(to)! : model.find(from)!;
      if (!target.main) return;
      const at = camera.current.toMap(inPane(event));
      const origin = placeOf(target.id);
      return void control.comments.comment(target.main, { spot: "step", name: `Step ${text ? `“${text}”` : "without a name"} from ${model.find(from)!.name} to ${model.find(to)!.name}`.slice(0, 200), x: Math.round(at.x - origin.x), y: Math.round(at.y - origin.y) });
    }
    if (hit?.revision) {
      const { revision, at } = hit;
      if (!isNear(revision)) return void control.comments.comment(revision, wholeScreen);
      if (revision.id === layerRevision?.id && running.has(revision.id)) return;
      // Its page has to load first. The click then counts there.
      setPointed(revision.id);
      return setClicked({ revisionId: revision.id, ...at });
    }
    if (hit) return planComment(hit.screen);
    const near = camera.current.nearest(inPane(event));
    const designed = near && (near.main ? near : nearestDesigned(near));
    if (!designed?.main) return;
    const [at, origin] = [camera.current.toMap(inPane(event)), placeOf(designed.id)];
    const spot: MapSpot = { spot: "missing", name: `Missing here, near ${designed.name}`.slice(0, 200), x: Math.round(at.x - origin.x), y: Math.round(at.y - origin.y) };
    void control.comments.comment(designed.main, spot);
  };

  // Pointer, wheel and keys.
  const inPane = ({ clientX, clientY }: { clientX: number; clientY: number }): Point => {
    const { x, y } = pane.current!.getBoundingClientRect();
    return { x: clientX - x, y: clientY - y };
  };
  const drag = useRef<{ pointerId: number; from: Point; last: Point; isMoving: boolean }>(undefined);
  const isOverMap = (target: EventTarget | null) => target instanceof Element && !target.closest(".map-zoom, .map-legend, .map-return, .comment-note, .studio-notice, [popover]");
  const panProps = {
    onPointerDown: ({ pointerId, isPrimary, button, clientX: x, clientY: y, target }: PointerEvent) => {
      if (isPrimary && button === 0 && isOverMap(target)) drag.current = { pointerId, from: { x, y }, last: { x, y }, isMoving: false };
    },
    onPointerMove: ({ pointerId, buttons, clientX: x, clientY: y }: PointerEvent) => {
      const now = drag.current;
      if (now?.pointerId !== pointerId) return;
      if (buttons === 0) return void (drag.current = undefined);
      if (!now.isMoving) {
        if (Math.hypot(x - now.from.x, y - now.from.y) < dragThreshold) return;
        now.isMoving = true;
        pane.current!.setPointerCapture(pointerId);
        setIsPanning(true);
      }
      pan(x - now.last.x, y - now.last.y);
      now.last = { x, y };
    },
    onLostPointerCapture: () => setIsPanning(false),
    // The end of a drag is no click, wherever it ends. A key has no `detail`, and always counts.
    onClickCapture: (event: MouseEvent) => {
      const wasDrag = drag.current?.isMoving;
      drag.current = undefined;
      if (wasDrag && event.detail > 0) event.stopPropagation();
    },
    onClick: (event: MouseEvent) => {
      if (!isOverMap(event.target)) return;
      const isSurface = (event.target as Element).closest(".comment-surface") !== null;
      if (isCommenting) return isSurface ? commentAt(event) : undefined;
      if (event.target === pane.current || event.target === world.current) review.release();
    },
  };
  // A trackpad sends a pinch as a wheel with Ctrl. React listens in a way that cannot keep the page from zooming.
  const turn = useEffectEvent((event: WheelEvent) => {
    if (!isOverMap(event.target) || event.defaultPrevented) return;
    event.preventDefault();
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
    if (!event.ctrlKey && !event.metaKey) return pan(-event.deltaX * unit, -event.deltaY * unit);
    // A mouse wheel makes much larger steps than fingers.
    zoom(Math.exp(-Math.max(-40, Math.min(40, event.deltaY * unit)) / 100), inPane(event));
  });
  useLayoutEffect(() => {
    const element = pane.current!;
    const listen = (event: WheelEvent) => turn(event);
    element.addEventListener("wheel", listen, { passive: false });
    return () => element.removeEventListener("wheel", listen);
  }, []);

  // The way through the flow, also with the keys. A branch comes in the order of its steps.
  const walk = model.walk(flow);
  const at = walk.indexOf(focusedScreen?.id ?? "");
  const stepTo = (id: string | undefined) => (id === undefined ? undefined : () => review.focusOn(id));
  const [goBack, goOn] = [stepTo(walk[at - 1]), stepTo(walk[at + 1])];
  useShortcuts("workspace", isHidden ? [] : mapBindings((command) => {
    // In comment mode, they lead from element to element.
    if (command === "previous" || command === "next") return isCommenting ? undefined : (command === "next" ? goOn : goBack)?.();
    if (command === "toggle") {
      if (current) openFocused(current);
    } else if (command === "fit") showFlow(undefined);
    else zoom(command === "in" ? 1.25 : 0.8);
  }));

  /** A button keeps the focus after a click, and the arrows still have to work then. */
  const walkFromButton = (event: KeyboardEvent) => {
    if (isCommenting || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || !(event.target as Element).closest("button")) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    (event.key === "ArrowRight" ? goOn : goBack)?.();
  };

  /** Tabbing to something that is out of sight brings it in. */
  const revealFocused = ({ target }: { target: Element }) => {
    const id = target.closest<HTMLElement>(".node")?.dataset["screen"];
    if (!id || !target.matches(":focus-visible")) return;
    const [box, seen] = [target.getBoundingClientRect(), pane.current!.getBoundingClientRect()];
    if (box.left >= seen.left && box.right <= seen.right && box.top >= seen.top && box.bottom <= seen.bottom) return;
    // A page can be larger than the window, and then its middle is in sight anyway.
    if (target.matches("iframe")) return;
    roam();
    const { width, height } = model.find(id)!.size;
    const fits = Math.max(width / seen.width, height / (seen.height - 120)) * camera.current.shown.scale < 1;
    const at = camera.current.layoutAt(camera.current.shown.scale).at.get(id)!;
    const middle = camera.current.toMap({ x: (box.left + box.right) / 2 - seen.left, y: (box.top + box.bottom) / 2 - seen.top });
    camera.current.reveal(id, fits ? width / 2 : middle.x - at.x, fits ? height / 2 : middle.y - at.y, camera.current.target.scale);
  };

  // The map comes back as it was left, and so does the keyboard.
  useLayoutEffect(() => {
    if (isHidden || !wantsFocus.current) return;
    wantsFocus.current = false;
    if (document.activeElement !== document.body) return;
    const card = root.current!.querySelector(`[data-revision="${CSS.escape(view.revisionId ?? "")}"]`);
    (card?.parentElement?.querySelector<HTMLElement>(".enter") ?? pane.current!).focus({ preventScroll: true });
  }, [isHidden, wantsFocus, view.revisionId]);

  // The button that closed the pane went away with it. Where the message is in sight, writing goes on there.
  const hasPane = tour !== undefined;
  const hadPane = useRef(hasPane);
  useLayoutEffect(() => {
    if (hadPane.current && !hasPane && !isHidden && document.activeElement === document.body) pane.current!.focus({ preventScroll: true });
    hadPane.current = hasPane;
  }, [hasPane, isHidden]);

  const isWide = control.isWide(discussionId);
  const isPaneOpen = tour !== undefined && !tour.isFolded;
  const questions = useQuestions(discussionId, control, disabled, isPaneOpen, isHidden);
  const target = firstQuestion(items, new Set(view.skipped)) ?? items[0];
  const openReview = () => {
    if (tour && (focusedScreen || !target)) return review.fold(false);
    review.start(focusedScreen?.id ?? target?.screenId);
  };
  const fold = () => {
    review.fold(true);
    questions.close();
  };
  const questionPane = { ...designs.questionPane, ...control.questionPane };
  const tourNode = (screen: MapScreen): NodeTour | undefined => {
    if (!isAtStop || !tour || stopScreen !== screen) return undefined;
    const { fresh, points, mark, viewed } = review;
    return { look: tour.look, revisionId: viewed?.id, fresh, points: tour.isFolded || !points ? [] : [...points.told, ...points.untold], mark, live: lives[viewed?.id ?? ""] };
  };
  const pinsOf = (screen: MapScreen) => waiting.filter((comment) => {
    // The layer has those of the page that it lies on.
    if (isCommenting && isOnPage(comment) && comment.revisionId === layerRevision?.id && running.has(comment.revisionId)) return false;
    return versionsOf(screen).some(({ id }) => id === comment.revisionId);
  });
  const stopNote = stopScreen && noteFor(stopScreen);
  const said = new Set((tour?.stops ?? []).filter((id) => {
    const place = model.find(id) && noteFor(model.find(id)!);
    const isAnswered = Object.values(answers).some((answer) => answer?.screenId === id) || picks[id] !== undefined;
    return isAnswered || (place && control.notes.textOf(place).trim() !== "") || comments.some(({ revisionId }) => model.screenOf(revisionId)?.id === id);
  }));
  const isOff = (id: string) => flow !== undefined && !model.flowsOf.get(id)?.includes(flow);
  const blocked = !focusedScreen ? "" : focusedScreen.planned ? (focusedScreen.planned.missing ? "The preview of this screen is missing" : "This screen is not designed yet") : !current ? "Bring one of the versions closer first" : isAtStop && tour?.look === "before" ? "This is how it was before" : "";

  return (
    <div ref={root} className="map-root" hidden={isHidden}>
      <MapHeader
        discussionId={discussionId} designs={designs} control={control} waiting={unsent} disabled={disabled}
        hasSendKey={!isHidden && !isPaneOpen}
        screen={focusedScreen} version={current} blocked={blocked} items={items} isReviewing={questions.open}
        questions={questions.trigger(review.points ? review.points.told.length + review.points.untold.length + review.points.more : changeCount(items), tour || target ? openReview : undefined, fold)} store={store}
        onReview={() => { questions.close(); review.start(focusedScreen?.id); }}
        onApprove={(revision) => {
          const isApproved = designs.approvedIds.has(revision.id);
          if (isApproved) return control.organize(revision, "remove");
          control.update(discussionId, ({ picks }) => ({ picks: { ...picks, [focusedScreen!.id]: undefined } }));
          return (revision.isSetAside ? control.setAside(revision, false) : Promise.resolve()).then(() => control.approve(revision));
        }}
        onAside={(revision) => setAside(focusedScreen!, revision, !revision.isSetAside)}
        onDistance={(level: Level) => {
          if (level === "far") return showFlow(undefined);
          const near = camera.current.nearest({ x: (size?.width ?? 0) / 2, y: (size?.height ?? 0) / 2 });
          if (!near) return;
          roam();
          camera.current.show(near.id, 0, level === "mid" ? 0.45 : 1);
        }}
        onHandoff={() => setIsPreviewing(true)}
      />
      {view.after && <p className="review-end" role="status">{view.after}</p>}
      <div ref={area} className="map-area" style={{ "--question-width": `${questionPane.width ?? 326}px` } as CSSProperties}>
        <div ref={pane} className="map" role="region" aria-label="Map of the feature" tabIndex={-1} data-panning={isPanning || undefined} {...panProps} onFocus={revealFocused} onKeyDown={walkFromButton}>
          <div ref={world} className="world" data-touring={isAtStop || undefined} style={size ? undefined : { visibility: "hidden" }}>
            <svg width="1" height="1" aria-hidden>
              <defs><marker id="map-tip" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" /></marker></defs>
              {model.links.map(({ from, to }) => <path key={`${from} ${to}`} className="way" data-off={isOff(from) || isOff(to) || undefined} data-planned={!!model.find(to)?.planned || undefined} markerEnd="url(#map-tip)" />)}
            </svg>
            {model.lanes.map((lane, index) => (lane.start || lane.path) && lane.name !== undefined && (
              <div key={lane.name} className="lane" data-lane={index} data-off={(flow !== undefined && flow !== lane.name) || undefined} style={{ "--room": `${(model.find(lane.start)?.size.width ?? 1040) * 0.86}px` } as React.CSSProperties}>
                <FlowName name={lane.name} actions={actions} isShown={flow === lane.name} />
                <small>{lane.path ? lane.path.map((id, at) => <span key={id}>{at > 0 && " → "}<button type="button" onClick={() => review.focusOn(id)}>{model.find(id)!.name}</button></span>) : <button type="button" onClick={() => review.focusOn(lane.start!)}>Starts in {model.find(lane.start)!.name}</button>}</small>
              </div>
            ))}
            {model.screens.map((screen) => {
              const versions = versionsOf(screen);
              const item = items.find(({ screenId }) => screenId === screen.id);
              const { question } = screen;
              const pick = versions.find(({ id }) => id === picks[screen.id]?.revisionId);
              return (
                <PinnedNode
                  key={screen.id} comments={pinsOf(screen)} numbers={numbers} onOpenComment={(comment) => {
                    control.comments.setOn(discussionId, true);
                    void control.comments.open(comment);
                  }}
                  node={{
                    screen, model, designs, actions, disabled, isOff: isOff(screen.id), shownFlow: flow, tour: tourNode(screen),
                    words: words.get(screen.id)?.join("\n"),
                    fresh: item?.fresh.map(({ page }) => page.revisionId).join(" ") ?? "",
                    hasQuestion: item?.question !== undefined,
                    isAnswered: question !== undefined && !designs.answered.has(question.text) && answers[question.text] !== undefined,
                    picked: pick && designs.label(pick),
                    isDraft: drafts[screen.id] !== undefined,
                    isAsideOpen: opened.includes(screen.id),
                    live: versions.filter(({ id }) => running.has(id)).map(({ id }) => id).join(" "),
                    used: isCommenting ? undefined : versions.find(({ id }) => id === usedId)?.id,
                  }}
                />
              );
            })}
            {model.links.map(({ from, to, text }, index) => <button key={`${from} ${to}`} type="button" className="link" data-off={isOff(from) || isOff(to) || undefined} hidden={text === ""} title={designs.flows.flatMap(({ steps }) => steps).find((step) => step.id === from && step.action === text)?.change || undefined} data-link={index} onClick={() => review.focusOn(to)}>{text}</button>)}
          </div>
          {tour?.isLoose && !tour.isAuto && <button type="button" className="outline map-return" onClick={review.comeBack}>Back to this stop</button>}
          {layerRevision && layerScreen && size && (
            <MapComments
              store={store} camera={camera} model={model} screen={layerScreen} revision={layerRevision} live={running.has(layerRevision.id) ? lives[layerRevision.id] : undefined} area={size}
              comments={comments} control={control} disabled={disabled || isHidden} numbers={numbers} clicked={clicked} onClicked={() => setClicked(undefined)} onPoint={pointAt} onSend={onSend}
              note={mapNote} isPageNote={note !== undefined && !mapNote}
            />
          )}
          {hasContext(model) && <Legend model={model} screen={focusedScreen} flow={flow} />}
          <ZoomControls store={store} onFit={() => showFlow(undefined)} onZoom={zoom} onPrevious={goBack} onNext={goOn} />
          {children}
        </div>
        {questions.open && size && <QuestionDividers area={area} saved={questionPane} onSize={control.saveQuestionPane} />}
        {questions.panel(focusedScreen && (current && !focusedScreen.planned ? { discussionId, screenId: focusedScreen.id, revision: current } : noteFor(focusedScreen)))}
        {isPaneOpen && tour && review.item && stopScreen && (
          <ReviewPanel id={questions.id}
            tour={tour} model={model} designs={designs} screen={stopScreen} item={review.item} fresh={review.fresh} points={review.points} parts={view} said={said} disabled={disabled}
            note={stopNote && control.notes.textOf(stopNote)}
            onSend={isWide && unsent.count > 0 ? () => control.send(discussionId) : undefined} hasSendKey={!isHidden}
            actions={{ close: () => { review.close(); questions.close(); }, go: review.go, next: review.next, look: review.look, mark: review.toggleMark, answer: review.answer, pick: review.pick, write: (text) => {
              // Found again, because nothing had a place yet when the Studio opened with this stop.
              const place = noteFor(stopScreen);
              if (place) control.notes.write(place, text);
            } }}
          />
        )}
      </div>
      {isPreviewing && <HandoffPreview designs={designs} onClose={() => setIsPreviewing(false)} onOpen={(revision) => {
        setIsPreviewing(false);
        control.open(revision);
      }} />}
    </div>
  );
}

/** What is proposed here and what only shows the flow. */
function Legend({ model: { screens, lanes, flowsOf }, screen, flow }: { model: MapModel; screen: MapScreen | undefined; flow: string | undefined }) {
  const shown = flow === undefined ? screens : screens.filter(({ id }) => flowsOf.get(id)?.includes(flow));
  const context = shown.filter(({ isContext }) => isContext).length;
  const flows = lanes.filter(({ isFlow }) => isFlow);
  const name = flow ?? (flows.length === 1 ? flows[0]!.name : flows.length > 1 && `${flows.length} flows`);
  return (
    <p className="map-legend" role="status">
      <span>{screen ? (screen.isContext ? "Context · Excluded from review" : "Design · Proposed change") : [name, `${shown.length - context} ${shown.length - context === 1 ? "design" : "designs"}`, `${context} context`].filter(Boolean).join(" · ")}</span>
      <span>{screen ? "Actions are simulated" : "Drag to pan · Click a screen to zoom"}</span>
    </p>
  );
}

/** Each comment has its place on the screen, which only the picture of the page knows while the page does not run. */
function PinnedNode({ node, comments, numbers, onOpenComment }: { node: Omit<Parameters<typeof ScreenNode>[0], "pins">; comments: DesignComment[]; numbers: ReadonlyMap<string, number>; onOpenComment: (comment: DesignComment) => void }) {
  const { screen, designs } = node;
  const versions = versionsOf(screen);
  const commented = designs.find(comments.find(({ target }) => "selector" in target || "elements" in target)?.revisionId);
  const picture = usePicture(commented && { ...pageOf(commented), device: commented.about?.device ?? "desktop" });
  const outline = picture?.status === "ready" ? picture.outline : undefined;
  const pins = comments.map((comment): NodePin => {
    const { target, revisionId } = comment;
    const top = versionTop(screen, Math.max(0, versions.findIndex(({ id }) => id === revisionId)));
    const [mark] = marksOf(target);
    const corner = (box: Pick<OutlineBox, "x" | "y" | "width">) => ({ x: Math.max(16, Math.min(screen.size.width - 16, box.x + box.width)), y: top + Math.max(0, Math.min(screen.size.height, box.y)) });
    const found = mark && "selector" in mark && revisionId === commented?.id ? outline?.find(({ selector }) => selector === mark.selector || mark.selector.startsWith(`${selector} >`)) : undefined;
    const at = mark && "spot" in mark ? { x: mark.x, y: mark.y } : isWholeScreen(target) || !mark ? { x: 16, y: top } : "points" in mark ? corner({ x: mark.points[0]![0], y: mark.points[0]![1], width: 0 }) : corner(found?.box ?? { x: screen.size.width - 24, y: 20, width: 0 });
    return { id: comment.id, number: numbers.get(comment.id)!, label: targetName(target), text: comment.text, at, onOpen: () => onOpenComment(comment) };
  });
  return <ScreenNode {...node} pins={pins} />;
}

interface MapCommentsProps {
  store: CameraStore;
  camera: RefObject<MapCamera>;
  model: MapModel;
  screen: MapScreen;
  revision: DesignRevision;
  live: LiveFrame | undefined;
  area: Size;
  comments: DesignComment[];
  control: ScreenProps["control"];
  disabled: boolean;
  numbers: ReadonlyMap<string, number>;
  clicked: { revisionId: string; x: number; y: number } | undefined;
  onClicked: () => void;
  onPoint: (event: { clientX: number; clientY: number }) => boolean;
  onSend: () => void;
  note: NonNullable<ReturnType<ScreenProps["control"]["comments"]["note"]>> | undefined;
  isPageNote: boolean;
}

/** The comment mode of the whole map. It follows the camera, so it is drawn apart from everything else. */
function MapComments(props: MapCommentsProps) {
  const isOn = props.control.comments.isOn(props.revision.discussionId) && !props.disabled;
  return isOn ? <FollowedComments {...props} /> : <Layer {...props} view={{ x: 0, y: 0, scale: 1 }} />;
}
function FollowedComments(props: MapCommentsProps) {
  return <Layer {...props} view={useCamera(props.store)} />;
}

const noFrame: RefObject<HTMLIFrameElement | null> = { current: null };

function Layer({ camera, model, screen, revision, live, area, comments, control, disabled, numbers, clicked, onClicked, onPoint, onSend, note, isPageNote, view }: MapCommentsProps & { view: Camera }) {
  const { discussionId } = revision;
  const discussions = useWorkspaceStore((state) => state.workspace!.discussions);
  const layout = camera.current.pane.width > 0 ? camera.current.layoutAt(view.scale) : undefined;
  const boxOf = (id: string, top: number, { width, height }: Size) => {
    const { x, y } = layout?.at.get(id) ?? { x: 0, y: 0 };
    return { x: x * view.scale + view.x, y: (y + top) * view.scale + view.y, width: width * view.scale, height: height * view.scale };
  };
  const top = versionTop(screen, Math.max(0, versionsOf(screen).findIndex(({ id }) => id === revision.id)));
  const page: FrameView = { frame: live?.frame ?? noFrame, hasScripts: live?.hasScripts ?? false, loads: live?.loads ?? 0, scale: view.scale, screen: boxOf(screen.id, top, screen.size), area };
  const mark = note?.marks[0];
  const noted = model.screenOf(note?.comment.revisionId) ?? screen;
  const at = mark && "spot" in mark ? { x: mark.x, y: mark.y } : { x: 16, y: versionTop(noted, Math.max(0, versionsOf(noted).findIndex(({ id }) => id === note?.comment.revisionId))) };
  const corner = boxOf(noted.id, 0, { width: 0, height: 0 });
  return (
    <>
      <CommentLayer {...page} revision={revision} comments={comments} control={control.comments} disabled={disabled} onSend={onSend} map={{ onPoint, numbers, clicked: clicked?.revisionId === revision.id ? clicked : undefined, onClicked, hasPage: live !== undefined, isPageNote }} />
      {note && control.comments.isOn(discussionId) && !disabled && (
        <NoteEditor
          key={note.comment.id}
          note={note}
          number={numbers.get(note.comment.id) ?? numbers.size + 1}
          isLost={false}
          box={undefined}
          at={{ x: corner.x + at.x * view.scale + 18, y: corner.y + at.y * view.scale + 14 }}
          area={area}
          threads={receiversOf(discussions, discussionId)}
          onThread={(threadId) => control.comments.choose(discussionId, threadId)}
          onWrite={(text) => control.comments.write(discussionId, text)}
          onSave={() => control.comments.keep(discussionId, true)}
          onCancel={() => control.comments.cancel(discussionId)}
          onDetach={undefined}
          onUndo={() => control.comments.undo(discussionId)}
          onLeave={() => control.comments.keep(discussionId)}
          onDelete={() => control.comments.remove(note.comment)}
        />
      )}
    </>
  );
}

