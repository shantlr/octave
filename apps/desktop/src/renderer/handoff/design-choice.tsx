import { Popover } from "../ui/popover.tsx";
import type { DesignRevision } from "@octave/contracts";
import { useId, useState } from "react";
import { Preview } from "../studio/preview.tsx";

export function DesignChoice({ revision, label, inline }: { inline?: boolean; revision: DesignRevision; label: string }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <div role="group" aria-label="Design">
      {inline ? <button className="inline-design" popoverTarget={id} aria-haspopup="dialog">
        <svg width="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M8 3H3v14h14v-5M8 10l3 3 6-8"/></svg> Approved mockup <b>{revision.title} · {label}</b>
        <span><svg width="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/></svg> Preview</span>
      </button> : <>
      <div className="field-label">Design</div>
      <button type="button" className="brief-design" popoverTarget={id}>
        <DesignPicture revision={revision} />
        <span>{label} · {revision.title}</span>
      </button></>}
      <Popover id={id} className="brief-lightbox" onToggle={(event) => setOpen(event.newState === "open")}>
        {inline ? <header>
          <strong>{revision.title} · {label}</strong>
          <button className="quiet" popoverTarget={id} popoverTargetAction="hide" autoFocus>Back to brief <kbd>Esc</kbd></button>
        </header> : <button className="quiet" popoverTarget={id} popoverTargetAction="hide">Close preview</button>}
        {open && <Preview revisionId={revision.id} title={revision.title} viewport={inline ? "auto" : "desktop"} />}
      </Popover>
    </div>
  );
}

/** A small preview, with the same isolation as in the Studio. */
export function DesignPicture({ revision }: { revision: DesignRevision }) {
  return (
    <div className="thumbnail" inert>
      <Preview revisionId={revision.id} title="" viewport="desktop" isThumbnail />
    </div>
  );
}
