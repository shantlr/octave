import type { DesignRevision } from "@octave/contracts";
import { useRef } from "react";
import { Dialog, Icon } from "../controls.tsx";
import { AsideButton } from "./aside-button.tsx";
import { ApprovalButton } from "./flow-parts.tsx";
import { sharedText } from "./flow-words.ts";
import { Preview } from "./preview.tsx";
import type { ScreenProps } from "./studio-parts.tsx";
import type { Designs } from "./studio-state.ts";
import { useFrameEscape } from "./use-frame-escape.ts";

/** One place in a flow, and the design of its screen that someone looks at there. */
export interface PreviewPlace {
  flow: string;
  screenId: string;
  revisionId: string;
}

/** Where a place is now. Undefined once its flow, its screen or its design has gone. */
export function findPlace(designs: Designs, place: PreviewPlace | undefined) {
  const steps = designs.flows.find(({ name }) => name === place?.flow)?.steps ?? [];
  const index = steps.findIndex(({ id }) => id === place?.screenId);
  const revision = steps[index]?.options.find(({ id }) => id === place?.revisionId);
  return revision && { steps, index, step: steps[index]!, revision };
}

type StepPreviewProps = Omit<ScreenProps, "base" | "discussionId"> & NonNullable<ReturnType<typeof findPlace>> & {
  onMove: (screenId: string, revision: DesignRevision) => void;
  onFull: () => void;
  onClose: () => void;
};

/** A screen of a flow over the canvas, from which the flow goes on. Closing it leaves the canvas as it was. */
export function StepPreview({ designs, control, disabled, steps, index, step, revision, onMove, onFull, onClose }: StepPreviewProps) {
  const label = designs.label(revision);
  const [before, after] = [steps[index - 1], steps[index + 1]];
  const area = useRef<HTMLDivElement>(null);
  useFrameEscape(area, onClose);
  return (
    <Dialog label={`Preview of ${label}`} className="step-preview" onClose={onClose}>
      <header>
        <strong title={revision.title}>{index + 1} / {steps.length} · {step.root.title} · {label}{revision.isSetAside && " · Set aside"}</strong>
        <button type="button" className="quiet" title="Comment on it, compare widths or export it" onClick={onFull}>Full preview ↗</button>
      </header>
      <div className="step-page" ref={area}>
        <Preview studio={revision.studio} revisionId={revision.id} title={`Preview of ${label}`} viewport={control.viewport} phone={control.phone} />
      </div>
      <div className="step-controls">
        <button type="button" className="outline" disabled={!before} onClick={() => onMove(before!.id, before!.current)}>← Back</button>
        {revision.isSetAside ? null : revision === step.current ? <ApprovalButton screen={step} revision={revision} designs={designs} control={control} disabled={disabled} /> : (
          <button type="button" className="approval" disabled={disabled} onClick={() => {
            void control.organize(revision, "try");
            onClose();
          }}>Try {label} in flow</button>
        )}
        <AsideButton revision={revision} designs={designs} control={control} disabled={disabled} />
        <button type="button" className="approval forward" title={step.change} onClick={() => (after ? onMove(after.id, after.current) : onClose())}>
          <span>{after ? step.action || "Next" : step.action || "Finish"}</span> →
        </button>
      </div>
    </Dialog>
  );
}

/** What Handoff takes along, before anyone goes there. */
export function HandoffPreview({ designs, onOpen, onClose }: { designs: Designs; onOpen: (flow: string, screenId: string, revision: DesignRevision) => void; onClose: () => void }) {
  const [count, all] = [designs.approved.length, designs.screens.length];
  const shares = Map.groupBy(designs.flows.flatMap(({ steps }) => steps), ({ id }) => id);
  return (
    <Dialog label="Handoff preview" className="handoff-preview" onClose={onClose}>
      <header><strong>Handoff preview</strong></header>
      <p>
        {count} of {all} {all === 1 ? "screen" : "screens"} included.{designs.flows.length > 1 && " Shared screens count once."}
        {count < all && " You can continue with missing steps. Only approved mockups will be attached."}
      </p>
      {designs.flows.map(({ name, steps }) => (
        <section key={name} aria-label={name}>
          <h3>{name}</h3>
          <ol>
            {steps.map(({ id, root, approved }, index) => (
              <li key={id}>
                <i>{index + 1}</i>
                <strong>{root.title}</strong>
                {approved ? (
                  <button type="button" className="outline" onClick={() => onOpen(name, id, approved)}>
                    <Icon name="check" small /> {designs.label(approved)}{sharedText(shares.get(id)!.length) && " · Shared"} ↗
                  </button>
                ) : <small>No approved mockup</small>}
              </li>
            ))}
          </ol>
        </section>
      ))}
    </Dialog>
  );
}
