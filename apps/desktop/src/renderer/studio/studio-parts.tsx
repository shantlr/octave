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

/** The whole window for the Studio, with the message below it. */
export function ExpandButton({ discussionId, control }: Pick<ScreenProps, "discussionId" | "control">) {
  const { isWide = false } = control.view(discussionId);
  return (
    <button type="button" className="quiet expand" aria-label={isWide ? "Shrink Studio" : "Expand Studio"} aria-pressed={isWide} title={isWide ? "Show the conversation beside the Studio again" : "Give the Studio the whole window"} onClick={() => control.update(discussionId, () => ({ isWide: !isWide, isTalking: false }))}>
      <Icon name={isWide ? "shrink" : "expand"} />
    </button>
  );
}

export function CloseButton({ discussionId, control }: Pick<ScreenProps, "discussionId" | "control">) {
  return (
    <button type="button" className="quiet" aria-label="Close Design Studio" title="Close (Esc)" onClick={() => control.close(discussionId)}>
      <Icon name="close" />
    </button>
  );
}
