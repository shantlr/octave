import { Opal } from "../../ui/opal.tsx";
import type { DesignRevision } from "@octave/contracts";
import { memo, useEffect, useEffectEvent, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Icon } from "../../controls.tsx";
import type { InspectorReply } from "../inspector-messages.ts";
import type { Designs } from "../studio-state.ts";
import type { Tour } from "../use-studio.ts";
import { LivePage, useFollowed, type LiveFrame } from "./live-page.tsx";
import { beforeGap, footOf, frame, isGrouped, thumbsOf, thumbSize, versionTop, type Point } from "./map-layout.ts";
import { versionsOf, type MapModel, type MapScreen } from "./map-model.ts";
import { retryPicture, usePicture } from "./pictures.ts";
import { RoleTag } from "./role-tag.tsx";
import { pageOf, type FreshVersion, type PageRef, type ReviewPoint } from "./review-items.ts";
import { Button } from "../../ui/button.tsx";

/** What the parts of the map can do. Always the same object, so that only screens that changed are drawn again. */
export interface MapActions {
  focus: (screenId: string, revisionId?: string) => void;
  open: (revision: DesignRevision) => void;
  review: (screenId: string) => void;
  showFlow: (name: string) => void;
  unfold: (screenId: string, revision: DesignRevision | undefined) => void;
  toggleAside: (screenId: string) => void;
  setAside: (screen: MapScreen, revision: DesignRevision, isSetAside: boolean) => Promise<unknown>;
  draft: (screen: MapScreen) => void;
  comment: (screen: MapScreen) => void;
  loaded: (revisionId: string, live: LiveFrame | undefined) => void;
  wheel: (reply: Extract<InspectorReply, { type: "wheel" }>, frame: HTMLIFrameElement) => void;
  goTo: (folder: string) => void;
}

/** What a review shows on this screen. */
export interface NodeTour {
  look: Tour["look"];
  /** The version that it looks at. */
  revisionId: string | undefined;
  fresh: FreshVersion | undefined;
  points: ReviewPoint[];
  mark: ReviewPoint | undefined;
  /** The page itself says where things are, also after it was scrolled. */
  live: LiveFrame | undefined;
}

export interface NodePin {
  id: string;
  number: number;
  label: string;
  text: string;
  at: Point;
  onOpen: () => void;
}

interface ScreenNodeProps {
  screen: MapScreen;
  model: MapModel;
  designs: Designs;
  actions: MapActions;
  disabled: boolean;
  /** The headline and sentence of what is new or open. */
  words: string | undefined;
  /** The versions that are new, by revision. */
  fresh: string;
  hasQuestion: boolean;
  isAnswered: boolean;
  picked: string | undefined;
  isDraft: boolean;
  isAsideOpen: boolean;
  /** The versions that run, by revision. */
  live: string;
  /** The version that takes clicks. */
  used: string | undefined;
  isOff: boolean;
  shownFlow: string | undefined;
  tour: NodeTour | undefined;
  pins: NodePin[];
}

/** A page at its own size. It starts as a picture, and a live page takes over without a gap. */
function ScreenPage({ revision, page, device, title, isLive, isUsed, onLoaded, onWheel, onGo, children }: { revision: DesignRevision; page: PageRef; device: MapScreen["device"]; title: string; isLive: boolean; isUsed: boolean; onLoaded: (live: LiveFrame | undefined) => void; onWheel?: MapActions["wheel"]; onGo?: MapActions["goTo"]; children?: ReactNode }) {
  const picture = usePicture({ ...page, device });
  // The earlier picture stays until the new one is there.
  const last = useRef<{ digest: string | null; address: string }>(undefined);
  if (picture?.status === "ready") last.current = { digest: page.digest, address: picture.address };
  const shown = last.current;
  const isStale = shown !== undefined && shown.digest !== page.digest;
  const hasFailed = picture?.status === "failed";
  return (
    <>
      {shown && !(isStale && hasFailed) && <img className="picture" src={shown.address} alt="" draggable={false} />}
      <Opal waiting={!shown && !hasFailed && !isUsed} label="Loading screen" />
      {hasFailed && (
        <div className="blank no-picture">
          <strong>No picture</strong><span>This page could not be drawn. It can still be opened.</span>
          <button type="button" className="outline" aria-label={`Try the picture of ${title} again`} onClick={() => retryPicture({ ...page, device })}>Try again</button>
        </div>
      )}
      {isLive && <LivePage key={`${page.revisionId} ${page.digest}`} page={page} studio={revision.studio} title={title} isUsed={isUsed} onLoaded={onLoaded} {...(onWheel && { onWheel })} {...(onGo && { onGo })} />}
      {children}
    </>
  );
}

/** Numbers what the agent told, and shows one change so that nothing else on the page stands out. */
function Marks({ tour: { points, mark }, live, on }: { tour: NodeTour; live: LiveFrame | undefined; on: "before" | "after" }) {
  const own = points.filter((point) => point.on === on && point.place && (point.number !== undefined || point === mark));
  const { places, show } = useFollowed(live, own.map(({ key, place }) => ({ id: key, selector: place!.selector })));
  const shown = mark?.on === on ? mark.place?.selector : undefined;
  const bring = useEffectEvent((selector: string) => show(selector));
  // It can be further down than the page shows.
  useEffect(() => {
    if (shown !== undefined && live) bring(shown);
  }, [shown, live]);
  return (
    <div className="marks">
      {own.map((point) => {
        const now = places[point.key];
        const box = typeof now === "object" ? now : now === undefined ? point.place!.box : undefined;
        if (!box) return null;
        const isShown = point === mark;
        const style: CSSProperties = { left: box.x, top: box.y, width: box.width, height: box.height };
        return (
          <div key={point.key} className="mark" data-shown={isShown || undefined} style={style}>
            {point.number !== undefined && <b>{point.number}</b>}
          </div>
        );
      })}
    </div>
  );
}

/** The page as it was last reviewed. A picture is enough, unless something has to be scrolled into view. */
function EarlierPage({ screen, tour, revision, page }: { screen: MapScreen; tour: NodeTour; revision: DesignRevision; page: PageRef }) {
  const [live, setLive] = useState<LiveFrame>();
  const { mark } = tour;
  const isBelow = mark?.on === "before" && mark.place !== undefined && mark.place.box.y + mark.place.box.height > screen.size.height;
  const isLive = useRef(false);
  if (isBelow) isLive.current = true;
  return (
    <ScreenPage revision={revision} page={page} device={screen.device} title={`${screen.name}, before`} isLive={isLive.current} isUsed={false} onLoaded={setLive}>
      <Marks tour={tour} live={live} on="before" />
    </ScreenPage>
  );
}

/** A small picture of what was set aside. */
function Thumb({ revision, screen, label, at, onOpen }: { revision: DesignRevision; screen: MapScreen; label: string; at: Point; onOpen: () => void }) {
  const picture = usePicture({ ...pageOf(revision), device: revision.about?.device ?? "desktop" });
  return (
    <button type="button" className="thumb" aria-label={`Open ${screen.name} ${label}, which was set aside`} title={`${label} · ${revision.title}`} style={{ left: at.x, top: at.y, ...thumbSize(screen) }} onClick={onOpen}>
      {picture?.status === "ready" && <img src={picture.address} alt="" draggable={false} />}
      <b>{label}</b>
    </button>
  );
}

const asSet = (list: string) => new Set(list.split(" ").filter(Boolean));

export const ScreenNode = memo(function ScreenNode({ screen, model, designs, actions, disabled, words, fresh, hasQuestion, isAnswered, picked, isDraft, isAsideOpen, live, used, isOff, shownFlow, tour, pins }: ScreenNodeProps) {
  const { id, name, purpose, size, planned, main, unfolded } = screen;
  const versions = versionsOf(screen);
  const isPair = isGrouped(screen);
  const [news, running] = [asSet(fresh), asSet(live)];
  const [headline, sentence] = words?.split("\n") ?? [];
  const title = model.titles.get(id);
  const isFlowTitle = title !== undefined && model.lanes.some((lane) => lane.isFlow && lane.name === title);
  const thumbs = thumbsOf(screen, isAsideOpen);
  const origin = model.find(model.origins.get(id));
  const flows = model.flowsOf.get(id) ?? [];
  const isApproved = main !== undefined && designs.approvedIds.has(main.id);
  const comparable = versions.filter(({ isSetAside }) => !isSetAside);
  const box = { width: size.width, height: size.height };
  const labelOf = (revision: DesignRevision) => (isPair ? `${name} ${designs.label(revision)}` : name);
  const showsBefore = tour?.look === "before" && tour.fresh?.before !== undefined;
  const before = tour?.fresh?.before;
  const beforeRevision = before && designs.find(before.revisionId);
  const isRedesign = versions.some((revision) => news.has(revision.id) && revision.named?.some((account) => account.isRedesign));
  const isOn = (revision: DesignRevision) => tour !== undefined && (tour.look === "all" || tour.revisionId === revision.id);

  return (
    <div className="node" data-screen={id} data-off={isOff || undefined} data-on={tour !== undefined || undefined} data-both={tour?.look === "both" || undefined} data-lone={(main?.isSetAside && !unfolded) || undefined} role="group" aria-label={name}>
      {isPair && <div className="group" style={{ left: -frame.left, top: -frame.top, width: size.width + frame.left + frame.right, height: footOf(screen) + frame.top }} />}
      <div className={planned ? "cap planned-cap" : "cap"} style={{ left: isPair ? -frame.left : 0, top: isPair ? -frame.top : 0, "--room": `${isPair ? size.width + frame.left : size.width}px` } as CSSProperties} title={purpose || undefined}>
        {title && (isFlowTitle ? <FlowName name={title} actions={actions} isShown={shownFlow === title} /> : <span className="flow">{title}</span>)}
        <button type="button" className="title" title="Move closer" onClick={() => actions.focus(id)}>{name}</button>
        {hasContext(model) && <RoleTag isContext={screen.isContext} />}
        {news.size > 0 && <span className="state kind">{!screenHasBefore(designs, screen) ? "New" : isRedesign ? "Redesigned" : "Changed"}</span>}
        {main?.isSetAside && !isPair && <span className="state">Set aside</span>}
        {isApproved && !isPair && <span className="state"><Icon name="check" small /> Approved</span>}
        {screen.approved && <button type="button" className="state" title="This earlier version goes along to Handoff" onClick={() => actions.open(screen.approved!)}>{designs.label(screen.approved)} is approved</button>}
        {(hasQuestion || isAnswered) && <button type="button" className="state" title="Go to this question" onClick={() => actions.review(id)}>{isAnswered ? "Answered" : "1 question"}</button>}
        {comparable.length > 1 && <button type="button" className="state" title="Compare the versions" onClick={() => actions.review(id)}>{picked ? `Going on with ${picked}` : `${comparable.length} versions`}</button>}
        {origin && <button type="button" className="state" title="This flow comes from there" onClick={() => actions.focus(origin.id)}>After {origin.name}</button>}
        {model.joins.get(id)?.map(({ to, flow }) => (
          <button key={`${flow} ${to}`} type="button" className="state" title={`“${flow}” goes on there`} onClick={() => actions.focus(to)}>Then {model.find(to)!.name} →</button>
        ))}
        {flows.length > 1 && <span className="state shared" title={flows.join(", ")}>In {flows.length} flows</span>}
        {purpose && <small>{purpose}</small>}
        {headline && <p><b>{headline}</b>{sentence}</p>}
      </div>

      {planned && (
        <article className="card planned" data-planned style={box} aria-label={`${name}, ${planned.missing ? "preview missing" : screen.isContext ? "not drawn yet" : "not designed yet"}`}>
          <button type="button" className="hit" tabIndex={-1} aria-label={`Move closer to ${name}`} onClick={() => actions.focus(id)} />
          <div className={screen.device === "phone" ? "blank phone" : "blank"}>
            <strong>{planned.missing ? "Preview missing" : screen.isContext ? "Not drawn yet" : "Not designed yet"}</strong>
            {purpose && <span>{purpose}</span>}
            <button type="button" className="outline" aria-pressed={isDraft} disabled={disabled} onClick={() => actions.draft(screen)}>{planned.missing ? (isDraft ? "Will be retried" : "Retry this step") : isDraft ? "Will be drafted" : "Draft this screen"}</button>
            <button type="button" className="outline" aria-label={`Comment on ${name}`} disabled={disabled} onClick={() => actions.comment(screen)}>Comment</button>
          </div>
        </article>
      )}

      {tour?.look === "both" && before && beforeRevision && (
        <article className="card before" data-on style={{ ...box, top: -size.height - beforeGap - (isPair ? 100 : 0) }} aria-label={`${name}, before`}>
          <EarlierPage screen={screen} tour={tour} revision={beforeRevision} page={before} />
        </article>
      )}
      {tour?.look === "both" && <span className="which" style={{ left: size.width, top: -size.height - beforeGap - (isPair ? 100 : 0) }}>Before</span>}

      {versions.map((revision, index) => {
        const isUnfolded = revision === unfolded;
        const isMain = index === 0;
        const asBefore = showsBefore && tour.revisionId === revision.id && before && beforeRevision;
        const isUsed = used === revision.id;
        const label = designs.label(revision);
        const top = versionTop(screen, index);
        const isShownInTour = isOn(revision);
        const state = revision.isSetAside ? "Set aside · " : designs.approvedIds.has(revision.id) ? "Approved · " : "";
        return (
          <div key={revision.id} className="version" data-on={isShownInTour || undefined} data-aside={revision.isSetAside} style={{ top }}>
            {isPair && <div className="letter">{label}</div>}
            <article className={asBefore ? "card before" : "card"} data-revision={asBefore ? undefined : revision.id} data-new={news.has(revision.id) || undefined} data-used={isUsed || undefined} style={box} aria-label={labelOf(revision)}>
              {asBefore ? (
                <EarlierPage key="before" screen={screen} tour={tour} revision={beforeRevision} page={before} />
              ) : (
                <ScreenPage key="now" revision={revision} page={pageOf(revision)} device={revision.about?.device ?? "desktop"} title={`${name} · ${label}`} isLive={running.has(revision.id)} isUsed={isUsed} onLoaded={(live) => actions.loaded(revision.id, live)} onWheel={actions.wheel} onGo={actions.goTo}>
                  {isShownInTour && tour!.look !== "all" && <Marks tour={tour!} live={tour!.live} on="after" />}
                </ScreenPage>
              )}
              {!isUsed && <button type="button" className="hit" aria-label={`Move closer to ${labelOf(revision)}`} tabIndex={-1} onClick={() => actions.focus(id, revision.id)} />}
            </article>
            <button type="button" className="enter outline" aria-label={`Open ${labelOf(revision)} in focused mode`} title="Open in focused mode" style={{ left: size.width }} onClick={() => actions.open(revision)}><Icon name="whole" /></button>
            {isPair && (
              <div className="version-line" style={{ top: size.height, "--room": `${size.width}px` } as CSSProperties}>
                <span>{state}{revision.about?.review?.tradeoff ?? revision.title}</span>
                {isUnfolded ? (
                  <>
                    <Button type="button" className="quiet" title="Compare it again" disabled={disabled} onClick={() => actions.setAside(screen, revision, false)}>Bring back</Button>
                    <button type="button" className="quiet" title="Make it small again" onClick={() => actions.unfold(id, undefined)}>Make small</button>
                  </>
                ) : comparable.length > 1 && !designs.approvedIds.has(revision.id) && (
                  <Button type="button" className="quiet" aria-label={`Set aside ${labelOf(revision)}`} title="Make it small and go on with the others. You can bring it back." disabled={disabled} onClick={() => actions.setAside(screen, revision, true)}>Set aside</Button>
                )}
              </div>
            )}
            {isMain && tour?.look === "both" && <span className="which" data-now style={{ left: size.width, top: 0 }}>After</span>}
          </div>
        );
      })}

      {screen.aside.slice(0, thumbs.shown).map((revision, index) => (
        <Thumb key={revision.id} revision={revision} screen={screen} label={designs.label(revision)} at={thumbs.at(index)} onOpen={() => actions.unfold(id, revision)} />
      ))}
      {thumbs.more > 0 && (
        <button type="button" className="thumb more" aria-expanded={isAsideOpen} aria-label={isAsideOpen ? "Show fewer" : `Show ${thumbs.more} more that were set aside`} style={{ left: thumbs.moreAt.x, top: thumbs.moreAt.y, width: size.width * 0.1, height: thumbSize(screen).height }} onClick={() => actions.toggleAside(id)}>
          {isAsideOpen ? "−" : `+${thumbs.more}`}
        </button>
      )}
      {screen.aside.length === 1 && (
        <div className="version-line beside" style={{ left: thumbSize(screen).width + 30, top: footOf(screen) + 40, "--room": `${size.width * 0.6}px` } as CSSProperties}>
          <div>{designs.label(screen.aside[0]!)} · Set aside</div>
          <div>{screen.aside[0]!.about?.review?.tradeoff ?? screen.aside[0]!.title}</div>
        </div>
      )}

      {pins.map((pin) => (
        <button key={pin.id} type="button" className="map-pin" style={{ left: pin.at.x, top: pin.at.y }} aria-label={`Comment ${pin.number} on ${pin.label}: ${pin.text}`} title={pin.text} onClick={pin.onOpen}>{pin.number}</button>
      ))}
    </div>
  );
});

/** Where everything is a proposal, nobody has to be told so. */
export const hasContext = ({ screens }: MapModel) => screens.some(({ isContext }) => isContext);

/** Whether the person has seen this screen in some form. */
const screenHasBefore = ({ reviewed }: Designs, { main }: MapScreen) => reviewed.some(({ directionId }) => directionId === main?.directionId);

export function FlowName({ name, actions, isShown }: { name: string; actions: MapActions; isShown: boolean }) {
  return <button type="button" className="flow" data-flow={name} aria-pressed={isShown} title="Show only this flow. A second click shows all." onClick={() => actions.showFlow(name)}>{name}</button>;
}
