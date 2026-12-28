import { useEffect, useEffectEvent, useRef } from "react";
import { Icon } from "../controls.tsx";
import type { DiscussionPanes, ReadyBrief } from "../panes.ts";
import { RightPane } from "../right-pane.tsx";
import { PreviewPage } from "../studio/preview.tsx";
import { useShortcuts } from "../ui/keys.ts";
import { useApprovedMockup } from "./use-approved-mockup.ts";
import "./approved-brief.css";

const widths = { min: 280, max: 1600 };

/** The mockup that went along with a brief, whatever became of the design since. It is only for looking. */
export function MockupPane({ discussionId, brief: { revisionId, number, designId }, isLeaving, panes }: { discussionId: string; brief: ReadyBrief; isLeaving: boolean; panes: DiscussionPanes }) {
  const mockup = useApprovedMockup(revisionId, designId);
  const pageId = designId ? revisionId + "/" + designId : revisionId;
  const pane = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const close = () => panes.close(discussionId);
  useEffect(() => {
    if (!isLeaving) closeButton.current!.focus();
  }, [isLeaving]);
  useShortcuts("workspace", [{ key: "Escape", editing: true, run: close }]);
  const closeFromPage = useEffectEvent(close);
  useEffect(() => {
    // A page in its sandbox keeps its keys to itself.
    const escape = ({ data, source }: MessageEvent) => {
      const frame = pane.current!.querySelector("iframe");
      if (data === "studio-escape" && frame && frame === document.activeElement && source === frame.contentWindow) closeFromPage();
    };
    window.addEventListener("message", escape);
    return () => window.removeEventListener("message", escape);
  }, []);
  const title = mockup?.title ?? "Mockup";
  return (
    <RightPane ref={pane} className="mockup-pane" label="Approved mockup" resizeLabel="Resize mockup" initialWidth={panes.mockupWidth ?? Math.round(Math.min(window.innerWidth * 0.44, 660))} limits={widths} onWidth={async (next) => panes.setMockupWidth(next)} onClose={close}>
      <header>
        <h2 title={title}>{title}</h2>
        <small>Mockup · Ready {number}</small>
        <button ref={closeButton} type="button" className="quiet" aria-label="Close mockup" title="Close mockup (Esc)" onClick={close}>
          <Icon name="close" />
        </button>
      </header>
      <PreviewPage id={pageId} html={mockup?.isInteractive ? undefined : mockup === null ? null : mockup?.html} address={mockup?.isInteractive ? `octave-studio://ready/${pageId}` : undefined} title={`Preview of ${title}`} viewport="auto" />
    </RightPane>
  );
}
