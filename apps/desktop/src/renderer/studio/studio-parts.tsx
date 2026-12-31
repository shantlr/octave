import type { DesignRevision } from "@octave/contracts";
import { Icon } from "../controls.tsx";
import { useExpandKey } from "./use-expand-key.ts";
import type { Designs } from "./studio-state.ts";
import type { StudioControl, Waiting } from "./use-studio.ts";

/** What every screen of the Studio gets. */
export interface ScreenProps {
  discussionId: string;
  designs: Designs;
  /** What the next revision continues from. */
  base: DesignRevision | undefined;
  control: StudioControl;
  /** What was said here and is not sent yet. */
  waiting: Waiting;
  disabled: boolean;
}

/** The whole window for the Studio. The button of the conversation leads back. */
export function ExpandButton({ discussionId, control }: Pick<ScreenProps, "discussionId" | "control">) {
  const { hint, keys } = useExpandKey(discussionId);
  if (control.isWide(discussionId)) return null;
  return (
    <button type="button" className="quiet expand" aria-label="Expand Studio" title={`Give the Studio the whole window${hint}`} aria-keyshortcuts={keys} onClick={() => control.update(discussionId, () => ({ isWide: true }))}>
      <Icon name="expand" />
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
