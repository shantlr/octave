import type { Discussion, Entry, WorkspaceSnapshot } from "@octave/contracts";
import { useMemo } from "react";
import { Icon } from "../controls.tsx";
import { fencedHtml } from "./fenced-html.ts";
import { designTitle } from "./preview-document.ts";
import { designsOf } from "./studio-state.ts";
import type { StudioControl } from "./use-studio.ts";

interface ReplyDesignsProps {
  /** Of the agent, and finished. */
  entry: Entry;
  discussion: Discussion;
  workspace: WorkspaceSnapshot;
  control: StudioControl;
  disabled: boolean;
}

/** Stands below a reply with HTML in it. Until someone presses a button, that is only text. */
export function ReplyDesigns({ entry, discussion, workspace, control, disabled }: ReplyDesignsProps) {
  const blocks = useMemo(() => fencedHtml(entry.text).map((html, block) => ({ html, block, title: designTitle(html) })), [entry.text]);
  const designs = useMemo(() => designsOf(workspace.designs, discussion.id), [workspace.designs, discussion.id]);
  if (blocks.length === 0) return null;
  const base = designs.find(control.view(discussion.id).revisionId) ?? designs.newest;
  const unopened = blocks.filter(({ block }) => !designs.ofBlock(entry.id, block));

  return (
    <section className="reply-designs" aria-label={blocks.length === 1 ? "Design in this reply" : "Designs in this reply"}>
      {unopened.length > 1 && (
        <button type="button" className="outline all" disabled={disabled} onClick={() => void control.openReply(discussion.id, entry.id, unopened, { type: "separate" })}>
          <Icon name="projects" /> Open {unopened.length} as directions
        </button>
      )}
      <ul>
        {blocks.map(({ block, html, title }) => {
          const opened = designs.ofBlock(entry.id, block);
          return (
            <li key={block} aria-label={title}>
              <Icon name="studio" />
              <span title={title}>{title}</span>
              {opened ? (
                <button type="button" className="outline" onClick={() => control.open(opened)}>
                  Show {designs.label(opened)}
                </button>
              ) : (
                <>
                  {base && (
                    <button type="button" className="quiet" disabled={disabled} onClick={() => void control.openReply(discussion.id, entry.id, [{ html, block }], { type: "separate" })}>
                      New direction
                    </button>
                  )}
                  <button type="button" className="outline" disabled={disabled} onClick={() => void control.openReply(discussion.id, entry.id, [{ html, block }], base ? { type: "iterate", baseId: base.id } : { type: "separate" })}>
                    {base ? `Open as ${designs.nextLabel(base)}` : "Open in Studio"}
                  </button>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
