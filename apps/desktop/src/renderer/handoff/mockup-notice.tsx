import type { ArtifactReference, BriefRevision, DesignRevision } from "@octave/contracts";
import { useId, useRef, useState, type ReactNode } from "react";
import { Icon } from "../controls.tsx";
import { useApprovedMockup } from "../implementation/use-approved-mockup.ts";
import { Preview, PreviewPage } from "../studio/preview.tsx";
import type { Designs } from "../studio/studio-state.ts";
import { useFrameEscape } from "../studio/use-frame-escape.ts";
import { Popover } from "../ui/popover.tsx";
import { mockupHeading, type OfferedMockup } from "./mockups.ts";
import { Button } from "../ui/button.tsx";

/** An approval or its undoing that the workspace does not show yet. A handoff in between would leave with the old state. */
export function useMockupChoice(designs: Designs) {
  const [change, setChange] = useState<{ id: string; isApproved: boolean }>();
  /** Approved here, so the way back stays here as well. */
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [problem, setProblem] = useState("");
  const isPending = change !== undefined && designs.approvedIds.has(change.id) !== change.isApproved;
  const choose = async (revision: DesignRevision, isApproved: boolean) => {
    if (isPending) return;
    setProblem("");
    setChange({ id: revision.id, isApproved });
    if (isApproved) setChosen((before) => [...before, revision.id]);
    const { designs: bridge } = window.octave;
    const result = await (isApproved ? bridge.approve(`approval-${crypto.randomUUID()}`, revision.id) : bridge.organize(revision.id, "remove", "")).catch(() => undefined);
    if (result?.status === "accepted") return;
    setChange(undefined);
    setProblem(isApproved ? "The approval was not saved. Try again." : "The approval is still there. Try again.");
  };
  return { isPending, /** The one that it is about. */ pendingId: isPending ? change.id : undefined, chosen, problem, choose };
}

interface NoticeProps {
  designs: Designs;
  mockups: OfferedMockup[];
  disabled: boolean;
  choice: ReturnType<typeof useMockupChoice>;
}

/** Which mockups go along with the brief, and which stay behind. It only tells, and nothing waits for an answer. */
export function MockupNotice({ designs, mockups, disabled, choice }: NoticeProps) {
  if (mockups.length === 0) return null;
  const labels = (isIncluded: boolean) => mockups.filter((mockup) => mockup.isIncluded === isIncluded).map(({ revision }) => designs.label(revision));
  const heading = mockupHeading({ included: labels(true), missing: labels(false), isApprovedHere: mockups.some(({ revision, isIncluded }) => isIncluded && choice.chosen.includes(revision.id)) });
  return (
    <section className="mockup-notice" aria-label="Mockup inclusion" data-missing={labels(false).length > 0 || undefined}>
      <b aria-live="polite">{heading}</b>
      <ul>
        {mockups.map(({ revision, isIncluded }) => {
          const label = designs.label(revision);
          const isChosen = choice.chosen.includes(revision.id);
          return (
            <MockupRow key={revision.id} label={label} title={revision.title} isIncluded={isIncluded} isSettled={isIncluded && !isChosen}
              preview={<Preview studio={revision.studio} revisionId={revision.id} title={`Preview of ${label}`} viewport="auto" />}>
              {(!isIncluded || isChosen) && <Button type="button" className="outline" isWorking={choice.pendingId === revision.id} workingText="Saving" disabled={disabled || choice.isPending} onClick={() => choice.choose(revision, !isIncluded)}>
                {isIncluded ? "Undo approval" : `Approve ${label}`}
              </Button>}
            </MockupRow>
          );
        })}
      </ul>
      {choice.problem && <p role="alert">{choice.problem}</p>}
    </section>
  );
}

/** The mockups of an approved version, as they were approved with it. */
export function ApprovedMockups({ revision, references }: { revision: BriefRevision; references: ArtifactReference[] }) {
  if (references.length === 0) return null;
  return (
    <section className="mockup-notice" aria-label="Mockup inclusion">
      <ul>{references.map((reference) => <ApprovedMockup key={reference.id} briefId={revision.id} reference={reference} />)}</ul>
    </section>
  );
}

function ApprovedMockup({ briefId, reference: { label, title, revision } }: { briefId: string; reference: ArtifactReference }) {
  const mockup = useApprovedMockup(briefId, revision!);
  const pageId = `${briefId}/${revision}`;
  return (
    <MockupRow label={label} title={title ?? mockup?.title ?? ""} isIncluded isSettled
      preview={<PreviewPage id={pageId} html={mockup?.isInteractive ? undefined : mockup === null ? null : mockup?.html} address={mockup?.isInteractive ? `octave-studio://ready/${pageId}` : undefined} title={`Preview of ${label}`} viewport="auto" />} />
  );
}

/** `isSettled`: approved before the modal opened. */
function MockupRow({ label, title, isIncluded, isSettled, preview, children }: { label: string; title: string; isIncluded: boolean; isSettled: boolean; preview: ReactNode; children?: ReactNode }) {
  return (
    <li>
      <Icon name={isIncluded ? "check" : "studio"} />
      <span><strong>{label}</strong> {title}{isSettled && <> <small>Approved</small></>}</span>
      <MockupPreview label={label} title={title}>{preview}</MockupPreview>
      {children}
    </li>
  );
}

/** The page as it works in the Studio. Looking at it approves nothing. */
function MockupPreview({ label, title, children }: { label: string; title: string; children: ReactNode }) {
  const id = useId();
  const popover = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  useFrameEscape(popover, () => popover.current!.hidePopover());
  return (
    <>
      <button type="button" className="outline" popoverTarget={id} aria-haspopup="dialog" aria-label={`Preview ${label}`}>Preview</button>
      <Popover id={id} ref={popover} className="mockup-preview" role="dialog" aria-label={`${label} preview`} onToggle={(event) => setIsOpen(event.newState === "open")}>
        <header>
          <strong>{label} · {title}</strong>
          <button type="button" className="outline" popoverTarget={id} popoverTargetAction="hide" autoFocus>Close</button>
        </header>
        {isOpen && children}
      </Popover>
    </>
  );
}
