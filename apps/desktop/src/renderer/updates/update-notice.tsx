import type { UpdateState } from "@octave/contracts";
import { useState } from "react";
import { Icon } from "../controls.tsx";
import { phaseLabels, progress } from "./update-words.ts";

/** One line at the bottom of the sidebar. It leads to the page about updates. */
export function UpdateNotice({ notice, onOpen }: { notice: UpdateState | undefined; onOpen: () => void }) {
  // Slides away with what it last said.
  const [last, setLast] = useState(notice);
  if (notice && notice !== last) setLast(notice);
  const shown = notice ?? last;
  return (
    <div className="update-fold" inert={!notice}>
      <div>
        <button className="update-notice" data-status={shown?.status} title="Open Updates" onClick={onOpen}>
          <span className="update-line">
            {shown && <Icon name={shown.status === "failed" ? "alert" : shown.status === "restarted" ? "check" : "update"} small />}
            <span aria-live="polite">{shown?.status === "running" ? phaseLabels[shown.phase] : shown?.status === "failed" ? "Update failed" : shown ? "Octave is up to date" : ""}</span>
            {shown?.status === "failed" && <b>Details</b>}
          </span>
          {shown?.status === "running" && (
            <span className="update-track"><i style={{ width: `${progress[shown.phase]}%` }} /></span>
          )}
        </button>
      </div>
    </div>
  );
}
