import type { DesignRevision } from "@octave/contracts";
import { Icon } from "../controls.tsx";
import type { Designs } from "./studio-state.ts";
import type { StudioControl } from "./use-studio.ts";

/** What every screen of the Studio gets. */
export interface ScreenProps {
  discussionId: string;
  designs: Designs;
  /** What the next revision continues from. */
  base: DesignRevision | undefined;
  control: StudioControl;
  disabled: boolean;
}

export function CanvasButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="outline canvas-toggle" aria-label="Canvas" aria-keyshortcuts="V" title="All revisions, and where they came from (V)" onClick={onClick}>
      <Icon name="canvas" /> <span>Canvas</span> <kbd>V</kbd>
    </button>
  );
}

export function CloseButton({ discussionId, control }: Pick<ScreenProps, "discussionId" | "control">) {
  return (
    <button type="button" className="quiet" aria-label="Close Design Studio" title="Close" onClick={({ currentTarget }) => control.close(discussionId, currentTarget.closest("dialog")!.open)}>
      <Icon name="close" />
    </button>
  );
}
