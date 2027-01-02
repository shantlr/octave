import type { DesignRevision } from "@octave/contracts";
import { useEffect, useMemo, type RefObject } from "react";
import type { Designs } from "../studio-state.ts";
import { focusedVersion } from "../studio-state.ts";
import type { StudioControl, StudioView, Tour } from "../use-studio.ts";
import type { MapCamera } from "./map-camera.ts";
import { frame, between } from "./map-layout.ts";
import { versionsOf, type MapModel } from "./map-model.ts";
import { usePicture } from "./pictures.ts";
import { inReviewOrder, pointsOf, reviewItems, withNewer, type ReviewItem } from "./review-items.ts";

interface ReviewOptions {
  discussionId: string;
  designs: Designs;
  model: MapModel;
  view: StudioView;
  control: StudioControl;
  camera: RefObject<MapCamera>;
  /** Runs once the map shows what was just decided. */
  after: (move: (camera: MapCamera) => void) => void;
}

/** Goes through what is new and open. It never approves anything, and looking at a screen does not count as reviewing it. */
export function useReview({ discussionId, designs, model, view, control, camera, after }: ReviewOptions) {
  const { answers, picks } = view;
  const items = useMemo(() => reviewItems(model, designs, { answers, picks }), [model, designs, answers, picks]);
  const { tour } = view;
  const update = (next: (view: StudioView) => StudioView) => control.update(discussionId, next);
  const change = (next: Partial<Tour>) => update((now) => ({ tour: now.tour && { ...now.tour, ...next } }));
  const liveOf = (id: string) => items.find(({ screenId }) => screenId === id);

  // A stop keeps what it was about, because passing it or commenting on it makes that old. Something newer takes its place, and new screens join at the end.
  useEffect(() => {
    if (!tour) return;
    const known = tour.stops.filter((id) => model.find(id)?.isContext === false);
    const added = tour.isAuto ? [] : items.filter(({ screenId, fresh }) => fresh.length > 0 && !known.includes(screenId)).map(({ screenId }) => screenId);
    const fresher = items.filter(({ screenId, fresh }) => fresh.length > 0 && [...known, ...added].includes(screenId) && JSON.stringify(tour.items[screenId]?.fresh) !== JSON.stringify(withNewer(tour.items[screenId]?.fresh, fresh))).map((item) => ({ ...item, fresh: withNewer(tour.items[item.screenId]?.fresh, item.fresh) }));
    if (known.length === 0) return update(() => ({ tour: undefined }));
    if (known.length === tour.stops.length && added.length === 0 && fresher.length === 0) return;
    const at = Math.max(0, Math.min(known.length - 1, known.indexOf(tour.stops[tour.at]!) >= 0 ? known.indexOf(tour.stops[tour.at]!) : tour.at));
    change({ stops: [...known, ...added], at, items: { ...tour.items, ...Object.fromEntries(fresher.map((item) => [item.screenId, item])) } });
  }, [items, model, tour]);

  const stopId = tour?.stops[tour.at];
  const screen = model.find(stopId);
  const versions = screen ? versionsOf(screen).filter(({ isSetAside }) => !isSetAside) : [];
  const viewed = versions.find(({ id }) => id === tour?.revisionId) ?? screen?.main;
  const live = stopId === undefined ? undefined : liveOf(stopId);
  const item: ReviewItem | undefined = stopId === undefined ? undefined : { screenId: stopId, isChoice: false, ...live, fresh: withNewer(tour?.items[stopId]?.fresh, live?.fresh) };
  const fresh = item?.fresh.find(({ page }) => page.revisionId === viewed?.id);
  const device = screen?.device ?? "desktop";
  const now = usePicture(fresh && { ...fresh.page, device });
  const before = usePicture(fresh?.before && { ...fresh.before, device });
  // Without a picture of one of them, only what the agent told is known.
  const isComparing = fresh !== undefined && (!now || (fresh.before !== undefined && !before));
  const points = useMemo(
    () => (fresh && !isComparing ? pointsOf(fresh, before?.status === "ready" ? before.outline : undefined, now?.status === "ready" ? now.outline : undefined) : undefined),
    [fresh, before, now, isComparing],
  );
  const mark = points && [...points.told, ...points.untold].find(({ key }) => key === tour?.mark);

  const isAtStop = tour !== undefined && !tour.isLoose && screen !== undefined;
  const focusedScreen = isAtStop ? screen : model.find(view.focus?.screenId);
  const current: DesignRevision | undefined = isAtStop ? (tour.look === "all" ? undefined : viewed) : focusedVersion(model, view.focus);
  /** An earlier page or several at once are only there to look at. */
  const used = isAtStop && (tour.look === "before" || tour.look === "all") ? undefined : current;

  const aim = (id: string, look: Tour["look"], revisionId: string | undefined) => after((map) => {
    const shown = model.find(id);
    if (shown) map.aim({ screenId: id, hasBefore: look === "both", version: look === "all" ? "all" : Math.max(0, versionsOf(shown).findIndex((revision) => revision.id === revisionId)) });
  });
  /** Whether all versions stay readable beneath each other. */
  const hasRoom = (id: string) => {
    const shown = model.find(id)!;
    const count = versionsOf(shown).length;
    const { width, height } = camera.current.pane;
    return Math.min((width - 40) / (shown.size.width + frame.left), (height - 115) / (count * (shown.size.height + between) - between + frame.top)) >= 0.25;
  };
  const lookFirst = (id: string): Tour["look"] => {
    const all = versionsOf(model.find(id)!).filter(({ isSetAside }) => !isSetAside);
    return all.length > 1 && !all.some((revision) => designs.approvedIds.has(revision.id)) && hasRoom(id) ? "all" : "after";
  };
  const visit = (now: Tour, at: number, revisionId?: string) => {
    const id = now.stops[at]!;
    const look = now.isAuto || revisionId ? "after" : lookFirst(id);
    const flow = view.flow && model.flowsOf.get(id)?.includes(view.flow) ? view.flow : undefined;
    update(() => ({ flow, after: undefined, focus: { screenId: id, revisionId }, tour: { ...now, at, look, revisionId, mark: undefined, isLoose: false } }));
    aim(id, look, revisionId ?? model.find(id)?.main?.id);
  };
  const start = (from: string | undefined, { isAuto = false, isFolded = isAuto, revisionId }: { isAuto?: boolean; isFolded?: boolean; revisionId?: string | undefined } = {}) => {
    const due = inReviewOrder(items, new Set(view.skipped));
    if (due.length === 0) return;
    const stops = due.map(({ screenId }) => screenId);
    visit({ stops, at: 0, isAuto, isFolded, isLoose: false, look: "after", items: Object.fromEntries(due.map((each) => [each.screenId, each])) }, Math.max(0, stops.indexOf(from ?? "")), revisionId);
  };
  /** The person moved on from the stop at hand. */
  const pass = () => {
    if (!item || !screen) return;
    if (item.fresh.length > 0) void window.octave.designs.review(item.fresh.map(({ page }) => page)).catch(() => undefined);
    const isLeftOpen = live?.isChoice || live?.question;
    update(({ skipped = [] }) => ({ skipped: isLeftOpen ? [...new Set([...skipped, screen.id])] : skipped.filter((id) => id !== screen.id) }));
  };
  const leave = (keepsScreen: boolean) => update(() => ({ tour: undefined, focus: keepsScreen && screen ? (isAtStop ? { screenId: screen.id, revisionId: viewed?.id } : view.focus) : undefined }));

  return {
    items, tour, stopId, screen, item, fresh, points, mark, viewed, isAtStop, focusedScreen, current, used,
    change,
    start,
    /** Shows a screen up close. What is new or open there comes along in one line, or in full when the Studio opens with its question. Nothing counts as reviewed. */
    focusOn: (id: string, revisionId?: string, isOpening = false) => {
      const shown = model.find(id);
      if (!shown) return;
      const version = versionsOf(shown).find((revision) => revision.id === revisionId) ?? shown.main;
      const flow = view.flow && !model.flowsOf.get(id)?.includes(view.flow) ? { flow: undefined } : {};
      if (!version?.isSetAside) {
        const at = tour?.stops.indexOf(id) ?? -1;
        if (tour && at >= 0) return visit(tour, at, version?.id);
        const live = liveOf(id);
        if (!tour && live) return start(id, { isAuto: true, isFolded: !(isOpening && (live.question || live.isChoice)), revisionId: version?.id });
      }
      update((now) => ({ ...flow, focus: { screenId: id, revisionId: version?.id }, after: undefined, tour: now.tour?.isAuto ? undefined : now.tour && { ...now.tour, isLoose: true } }));
      after((map) => map.show(id, Math.max(0, versionsOf(shown).findIndex((revision) => revision === version))));
    },
    go: (at: number) => {
      if (!tour) return;
      if (at > tour.at) pass();
      visit({ ...tour, isAuto: false, isFolded: false }, at);
    },
    next: () => {
      if (!tour) return;
      if (tour.at < tour.stops.length - 1) {
        pass();
        return visit({ ...tour, isAuto: false, isFolded: false }, tour.at + 1);
      }
      pass();
      const others = items.filter(({ screenId }) => screenId !== stopId);
      const stillNew = others.filter((each) => each.fresh.length > 0).length;
      const open = items.filter(({ isChoice, question }) => isChoice || question).length;
      const words = [stillNew > 0 ? `${stillNew} ${stillNew === 1 ? "screen is" : "screens are"} still new.` : "That’s everything new.", open > 0 && `${open} ${open === 1 ? "question stays" : "questions stay"} open.`, "What you passed isn’t approved."];
      leave(false);
      update(() => ({ after: words.filter(Boolean).join(" ") }));
      after((map) => map.start());
      control.focusMessage(discussionId);
    },
    close: () => leave(true),
    /** The panel that came with a screen goes with it. */
    release: () => {
      if (tour && !tour.isAuto && !tour.isLoose) return;
      if (tour?.isAuto) leave(false);
      else if (view.focus) update(() => ({ focus: undefined }));
    },
    fold: (isFolded: boolean) => {
      if (!tour || !stopId) return;
      const look = isFolded && (tour.look === "before" || tour.look === "both") ? "after" : tour.look;
      change({ isFolded, look, mark: undefined });
      if (!tour.isLoose) aim(stopId, look, viewed?.id);
    },
    look: (look: Tour["look"], revisionId?: string) => {
      if (!tour || !stopId) return;
      // A flip between before and after leaves everything in its place.
      const isFlip = !tour.isLoose && [look, tour.look].every((each) => each === "before" || each === "after") && (revisionId ?? viewed?.id) === viewed?.id;
      change({ look, revisionId: revisionId ?? tour.revisionId, mark: look === "both" ? tour.mark : undefined, isLoose: false });
      if (!isFlip) aim(stopId, look, revisionId ?? viewed?.id);
    },
    toggleMark: (key: string) => {
      if (!tour || !stopId || !points) return;
      const point = tour.mark === key ? undefined : [...points.told, ...points.untold].find((each) => each.key === key);
      const look = tour.look === "both" ? "both" : point?.on === "before" ? "before" : "after";
      change({ mark: point?.key, look, isLoose: false });
      if (tour.isLoose) aim(stopId, look, viewed?.id);
    },
    comeBack: () => {
      if (!tour || !stopId) return;
      update(() => ({ flow: undefined, focus: { screenId: stopId, revisionId: viewed?.id }, tour: { ...tour, isLoose: false } }));
      aim(stopId, tour.look, viewed?.id);
    },
    aimAgain: () => {
      if (isAtStop && stopId) aim(stopId, tour.look, viewed?.id);
    },
    /** Someone looks around. The stop waits. */
    roam: () => {
      if (isAtStop) update((now) => ({ focus: used && screen ? { screenId: screen.id, revisionId: used.id } : undefined, tour: now.tour && { ...now.tour, isLoose: true } }));
    },
    answer: (question: string, option: string) => {
      if (!screen) return;
      update(({ answers = {} }) => ({ answers: { ...answers, [question]: answers[question]?.option === option ? undefined : { screenId: screen.id, screen: screen.name, option } } }));
    },
    pick: (revisionId: string) => {
      if (!screen) return;
      update(({ picks = {} }) => ({ picks: { ...picks, [screen.id]: picks[screen.id]?.revisionId === revisionId ? undefined : { screen: screen.name, revisionId } } }));
    },
  };
}

export type Review = ReturnType<typeof useReview>;
