import { Popover } from "../ui/popover.tsx";
import type { DesignRevision } from "@octave/contracts";
import { useId, useState } from "react";
import { Icon } from "../controls.tsx";
import { Preview } from "../studio/preview.tsx";

export function DesignChoice({ revision, label, inline, isApproved }: { inline?: boolean; isApproved?: boolean; revision: DesignRevision; label: string }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <div role="group" aria-label="Design">
      {inline ? <button className="inline-design" popoverTarget={id} aria-haspopup="dialog">
        <Icon name="studio" /> Approved mockup <b>{revision.title} · {label}</b>
        <span><Icon name="eye" /> Preview</span>
      </button> : <>
      <div className="field-label">Design</div>
      <button type="button" className="brief-design" popoverTarget={id}>
        <DesignPicture revision={revision} />
        <span>{label} · {revision.title}</span>
        {isApproved && <small><Icon name="check" small /> Approved</small>}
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
