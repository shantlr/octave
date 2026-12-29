import type { DesignRevision } from "@octave/contracts";
import type { ScreenProps } from "./studio-parts.tsx";

/** Takes one design out of consideration, or back into it. An approved one goes along to Handoff, so it has no such button. */
export function AsideButton({ revision, designs, control, disabled, className = "outline aside" }: Pick<ScreenProps, "designs" | "control" | "disabled"> & { revision: DesignRevision; className?: string }) {
  const { isSetAside = false } = revision;
  if (designs.approvedIds.has(revision.id)) return null;
  const words = isSetAside ? "Bring back" : "Set aside";
  return (
    // The second click of a double click would take the first one back.
    <button type="button" className={className} aria-label={`${words} ${designs.label(revision)}`} disabled={disabled} onClick={({ detail }) => detail < 2 && void control.setAside(revision, !isSetAside)}>
      {words}
    </button>
  );
}
