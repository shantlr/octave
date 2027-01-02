import type { BriefRevision, DesignRevision } from "@octave/contracts";

/** Whether an approved version is still exactly what is on screen. */
export const isUnchanged = ({ markdown, artifacts }: BriefRevision, now: string, mockups: DesignRevision[]) =>
  markdown === now && mockups.every((page) => {
    const frozen = artifacts.find((ref) => ref.revision === page.id);
    return !page.studio || (frozen?.digest === page.studio.digest && frozen.title === page.title);
  });
