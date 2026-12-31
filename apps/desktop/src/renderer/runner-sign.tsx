import type { Discussion } from "@octave/contracts";
import { Icon } from "./controls.tsx";
import { describeRunner } from "./runner-place.ts";
import { useWorkspaceStore } from "./workspace.ts";
import "./runner-sign.css";

/** In the sidebar, for as long as the session belongs to a runner. A folded discussion also speaks for the work `below` it. */
export function RunnerSign({ discussion, below }: { discussion: Discussion; below: readonly Discussion[] }) {
  const place = useWorkspaceStore(state => describeRunner(discussion, below, state.workspace?.runners));
  if (!place) return null;
  return (
    <span className="runner-sign" role="img" aria-label={place}>
      <Icon name="runner" small />
      <span className="runner-name" aria-hidden="true">{place}</span>
    </span>
  );
}
