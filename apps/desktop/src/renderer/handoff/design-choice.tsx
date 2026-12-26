import { briefDesign, designReference, type ArtifactReference, type Brief, type DesignRevision } from "@octave/contracts";
import { Preview } from "../studio/preview.tsx";
import type { Designs } from "../studio/studio-state.ts";

/** The design of a brief beside the one that is approved now. They differ when another one was approved since, and nothing here changes that by itself. */
export function designState(brief: Pick<Brief, "artifacts">, designs: Designs) {
  const reference = briefDesign(brief);
  const approved = designs.find(designs.approvedId);
  return { reference, approved, isBehind: reference !== undefined && approved !== undefined && reference.revision !== approved.id };
}

interface DesignChoiceProps {
  brief: Brief;
  designs: Designs;
  onChoose: (design: ArtifactReference | null) => void;
}

/** Offers the approved design, and keeps to the exact revision that was chosen. */
export function DesignChoice({ brief, designs, onChoose }: DesignChoiceProps) {
  const { reference, approved, isBehind } = designState(brief, designs);
  if (!reference && designs.directions.length === 0) return null;
  const shown = reference ? designs.find(reference.revision ?? undefined) : approved;
  const label = reference?.label ?? (approved && designs.label(approved));
  const include = (revision: DesignRevision) => onChoose(designReference(revision, designs.label(revision)));
  return (
    <fieldset>
      <legend className="field-label">Design</legend>
      {label === undefined ? (
        <p className="none">No design is approved yet. Approve one in the Design Studio to add it here.</p>
      ) : (
        <div className="brief-design">
          {shown && <DesignPicture revision={shown} />}
          <label>
            <input type="checkbox" checked={reference !== undefined} onChange={({ target }) => (target.checked ? approved && include(approved) : onChoose(null))} />
            <span>
              {label}
              {shown && ` · ${shown.title}`}
            </span>
          </label>
        </div>
      )}
      {isBehind && (
        <p className="brief-design-behind" role="status">
          You approved {designs.label(approved!)} since. This brief still has {label}.
          <button type="button" className="quiet" onClick={() => include(approved!)}>
            Use {designs.label(approved!)}
          </button>
        </p>
      )}
    </fieldset>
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
