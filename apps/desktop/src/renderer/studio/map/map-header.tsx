import type { DesignRevision } from "@octave/contracts";
import { useId } from "react";
import { Icon, Menu } from "../../controls.tsx";
import { CloseButton, ExpandButton, type ScreenProps } from "../studio-parts.tsx";
import { ConversationButton, SendWaiting } from "../wide-tools.tsx";
import { useCameraValue, type CameraStore } from "./camera-store.ts";
import { levelOf, type Level } from "./map-layout.ts";
import type { MapScreen } from "./map-model.ts";
import { ContextTag } from "./role-tag.tsx";
import { reviewLabel, type ReviewItem } from "./review-items.ts";
import { Button } from "../../ui/button.tsx";

interface MapHeaderProps extends Omit<ScreenProps, "base"> {
  /** What someone moved close to. */
  screen: MapScreen | undefined;
  version: DesignRevision | undefined;
  /** Why nothing can be decided about it now. */
  blocked: string;
  items: ReviewItem[];
  questions: React.ReactNode;
  isReviewing: boolean;
  /** Whether Cmd+Enter belongs to the button here. */
  hasSendKey: boolean;
  store: CameraStore;
  onReview: () => void;
  onApprove: (revision: DesignRevision) => Promise<unknown>;
  onAside: (revision: DesignRevision) => Promise<unknown>;
  onDistance: (level: Level) => void;
  onHandoff: () => void;
}

const distances: [Level, string][] = [["far", "Feature"], ["mid", "Screens"], ["near", "Detail"]];

/** It is about the focused screen, and about the whole feature without one. */
export function MapHeader({ discussionId, designs, control, waiting, disabled, screen, version, blocked, items, questions, isReviewing, hasSendKey, store, onReview, onApprove, onAside, onDistance, onHandoff }: MapHeaderProps) {
  const tip = useId();
  const isCommenting = control.comments.isOn(discussionId) && !disabled;
  const isApproved = version !== undefined && designs.approvedIds.has(version.id);
  const count = screen ? [screen.main, ...screen.variants].length : 0;
  return (
    <header className="map-header">
      <ConversationButton discussionId={discussionId} control={control} />
      <h2>{screen ? `${screen.name}${count > 1 && version ? ` ${designs.label(version)}` : ""}` : "Studio"}</h2>
      {screen?.isContext && <ContextTag />}
      {/* Nothing is proposed on a context screen. One that was set aside still finds its way back. */}
      {screen && (!screen.isContext || version?.isSetAside) && (
        <div className="map-decisions" role="group" aria-label="This screen">
          <Button type="button" className="outline" disabled={disabled || !version || !!blocked || isApproved} title={blocked || (isApproved ? "Remove its approval first" : version?.isSetAside ? "Consider it again" : "You can bring it back")} onClick={({ detail }) => detail < 2 && version && onAside(version)}>
            {version?.isSetAside ? "Bring back" : "Set aside"}
          </Button>
          {!screen.isContext && <Button type="button" className="outline map-approve" aria-pressed={isApproved} disabled={disabled || !version || !!blocked} title={blocked || (isApproved ? "Remove the approval" : "Approve this mockup")} onClick={({ detail }) => detail < 2 && version && onApprove(version)}>
            {isApproved && <Icon name="check" small />}{isApproved ? "Approved" : "Approve"}
          </Button>}
        </div>
      )}
      {!isReviewing && <button type="button" className="primary map-review" disabled={items.length === 0} onClick={onReview}>{reviewLabel(items)}</button>}
      <button type="button" className="outline comment-toggle" aria-label="Comment" aria-pressed={isCommenting} aria-keyshortcuts="C" aria-describedby={tip} disabled={disabled} onClick={() => control.comments.setOn(discussionId, !isCommenting)}>
        <Icon name="comment" /> <span>Comment</span>
      </button>
      <div className="comment-tip" role="tooltip" id={tip}>Click an element. Click again to deselect. Drag to draw freehand. Click empty space to say what’s missing there. <kbd>Esc</kbd> Cancel or exit.</div>
      {!screen && <Distance store={store} onDistance={onDistance} />}
      {!isReviewing && <SendWaiting discussionId={discussionId} control={control} waiting={waiting} disabled={disabled} shortcut={hasSendKey} />}
      <ExpandButton discussionId={discussionId} control={control} />
      <Menu label="More actions" className="quiet" icon={<Icon name="more" />}>
        <Button type="button" disabled={disabled} onClick={() => control.ask(discussionId, { type: "directions" })}>Ask for three directions</Button>
        <button type="button" disabled={disabled} onClick={() => control.startPaste(discussionId)}>Paste HTML…</button>
        <button type="button" onClick={onHandoff}>Handoff preview{designs.proposals.length > 0 && ` · ${designs.approved.length} of ${designs.proposals.length}`}</button>
      </Menu>
      {questions}
      <CloseButton discussionId={discussionId} control={control} />
    </header>
  );
}

function Distance({ store, onDistance }: { store: CameraStore; onDistance: (level: Level) => void }) {
  const level = useCameraValue(store, ({ scale }) => levelOf(scale));
  return (
    <div className="viewports map-distance" role="group" aria-label="Distance">
      {distances.map(([each, name]) => <button key={each} type="button" aria-pressed={level === each} onClick={() => onDistance(each)}>{name}</button>)}
    </div>
  );
}

interface ZoomControlsProps {
  store: CameraStore;
  onFit: () => void;
  onZoom: (factor: number) => void;
  /** Goes through the flow. Missing at its ends, and both with a single screen. */
  onPrevious: (() => void) | undefined;
  onNext: (() => void) | undefined;
}

export function ZoomControls({ store, onFit, onZoom, onPrevious, onNext }: ZoomControlsProps) {
  const percent = useCameraValue(store, ({ scale }) => Math.round(scale * 100));
  return (
    <div className="map-zoom">
      {(onPrevious || onNext) && (
        <>
          <button type="button" className="quiet" aria-label="Previous screen" aria-keyshortcuts="ArrowLeft" title="Previous screen (←)" disabled={!onPrevious} onClick={onPrevious}><Icon name="back" /></button>
          <button type="button" className="quiet" aria-label="Next screen" aria-keyshortcuts="ArrowRight" title="Next screen (→)" disabled={!onNext} onClick={onNext}><Icon name="next" /></button>
        </>
      )}
      <button type="button" className="outline" aria-keyshortcuts="0" title="Show everything (0)" onClick={onFit}>Fit all</button>
      <button type="button" className="quiet" aria-label="Zoom out" aria-keyshortcuts="-" title="Zoom out (-)" onClick={() => onZoom(0.8)}><Icon name="minus" /></button>
      <output aria-label="Zoom">{percent}%</output>
      <button type="button" className="quiet" aria-label="Zoom in" aria-keyshortcuts="+" title="Zoom in (+)" onClick={() => onZoom(1.25)}><Icon name="plus" /></button>
    </div>
  );
}
