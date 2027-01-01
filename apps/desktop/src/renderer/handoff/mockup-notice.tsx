import type { DesignRevision } from "@octave/contracts";
import { useId, useRef, useState } from "react";
import { Icon } from "../controls.tsx";
import { Preview } from "../studio/preview.tsx";
import type { Designs } from "../studio/studio-state.ts";
import { useFrameEscape } from "../studio/use-frame-escape.ts";
import { Popover } from "../ui/popover.tsx";
import { noticeTitle } from "./mockups.ts";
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
  revisions: DesignRevision[];
  isMentioned: boolean;
  disabled: boolean;
  choice: ReturnType<typeof useMockupChoice>;
}

/** Which mockups would stay behind. It only tells, and nothing waits for an answer. */
export function MockupNotice({ designs, revisions, isMentioned, disabled, choice }: NoticeProps) {
  const isIncluded = ({ id }: DesignRevision) => designs.approvedIds.has(id);
  const labels = (some: DesignRevision[]) => some.map(designs.label);
  const missing = revisions.filter((revision) => !isIncluded(revision));
  const isOne = revisions.length === 1;
  return (
    <section className="mockup-notice" aria-label="Mockup inclusion" data-included={missing.length === 0 || undefined}>
      <b aria-live="polite">{missing.length < revisions.length && <Icon name="check" small />} {noticeTitle({ included: labels(revisions.filter(isIncluded)), missing: labels(missing), isMentioned })}</b>
      <ul>
        {revisions.map((revision) => {
          const label = designs.label(revision);
          return (
            <li key={revision.id} data-one={isOne || undefined}>
              <span>{!isOne && <strong>{label}</strong>} {revision.title}</span>
              <MockupPreview revision={revision} label={label} />
              <Button type="button" className="outline" isWorking={choice.pendingId === revision.id} disabled={disabled || choice.isPending} onClick={() => choice.choose(revision, !isIncluded(revision))}>
                {isIncluded(revision) ? "Undo approval" : `Approve ${label}`}
              </Button>
            </li>
          );
        })}
      </ul>
      {choice.problem && <p role="alert">{choice.problem}</p>}
    </section>
  );
}

/** The page as it works in the Studio. Looking at it approves nothing. */
function MockupPreview({ revision, label }: { revision: DesignRevision; label: string }) {
  const id = useId();
  const popover = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  useFrameEscape(popover, () => popover.current!.hidePopover());
  return (
    <>
      <button type="button" className="outline" popoverTarget={id} aria-haspopup="dialog">Preview {label}</button>
      <Popover id={id} ref={popover} className="mockup-preview" role="dialog" aria-label={`${label} preview`} onToggle={(event) => setIsOpen(event.newState === "open")}>
        <header>
          <strong>{label} · {revision.title}</strong>
          <button type="button" className="outline" popoverTarget={id} popoverTargetAction="hide" autoFocus>Close</button>
        </header>
        {isOpen && <Preview studio={revision.studio} revisionId={revision.id} title={`Preview of ${label}`} viewport="auto" />}
      </Popover>
    </>
  );
}
