import type { DesignsSnapshot } from "@octave/contracts";
import { Icon } from "../controls.tsx";
import { mapOf } from "./map/map-model.ts";
import { Preview } from "./preview.tsx";
import { designsOf, lookAt } from "./studio-state.ts";
import type { StudioControl } from "./use-studio.ts";

interface ReplyDesignsProps {
  runId: string;
  discussionId: string;
  designs: DesignsSnapshot;
  control: StudioControl;
}

export function ReplyDesigns({ runId, discussionId, designs, control }: ReplyDesignsProps) {
  const changes = designs.replyDesigns?.filter(change => change.runId === runId);
  if (!changes?.length) return null;
  const collection = designsOf(designs, discussionId);
  const view = control.view(discussionId);
  const { selected } = lookAt(collection, view, mapOf(collection, view));
  const activeRun = view.replyRunId ?? designs.replyDesigns?.findLast(change => change.revisionId === selected?.id)?.runId;
  const showing = activeRun === runId && control.isOpen(discussionId);

  return (
    <section className="reply-designs" aria-label="Mockups in this reply">
      {changes.map(({ revisionId, change }) => {
        const revision = collection.find(revisionId);
        if (!revision) return null;
        const label = collection.label(revision);
        return (
          <button type="button" key={revisionId} aria-current={showing && selected?.id === revisionId || undefined} onClick={() => control.open(revision, runId)}>
            <span className="thumbnail" aria-hidden="true">
              <Preview key={revision.studio?.digest} revisionId={revisionId} studio={revision.studio} title={revision.title} viewport="phone" isThumbnail />
            </span>
            <strong>{revision.title}<small>{change} · {label}{collection.isContext(revision) && " · Context"}</small></strong>
            <span className="open-studio">Open <span>in Studio</span>
              <Icon name="studio" />
            </span>
          </button>
        );
      })}
    </section>
  );
}
