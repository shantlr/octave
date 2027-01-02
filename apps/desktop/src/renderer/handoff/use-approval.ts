import type { Brief, BriefRevision, DesignRevision } from "@octave/contracts";
import { useRef } from "react";

export type Approval = { status: "approved"; revisionId: string } | { status: "failed"; problem: string };

/** Everything that an approval freezes: the text, and the pages of its mockups. The Studio can change a page without a new ID. */
const contentOf = (markdown: string, mockups: DesignRevision[]) => JSON.stringify([markdown, mockups.map(({ id, title, studio }) => [id, studio && [studio.digest, title]])]);

/** Approves the brief as it is on screen. The same content is approved only once, also when its answer got lost or the start failed afterwards. */
export function useApproval(discussionId: string) {
  const asked = useRef<{ content: string; id: string }>(undefined);
  return async (brief: Brief, markdown: string, mockups: DesignRevision[], ready: BriefRevision | undefined): Promise<Approval> => {
    if (ready) return { status: "approved", revisionId: ready.id };
    const content = contentOf(markdown, mockups);
    if (asked.current?.content !== content) asked.current = { content, id: `brief-${crypto.randomUUID()}` };
    const { id } = asked.current;
    const result = await window.octave.briefs.approve(discussionId, id, brief, markdown).catch(() => undefined);
    if (result?.status === "accepted") return { status: "approved", revisionId: id };
    return { status: "failed", problem: result?.reason === "out-of-date" ? "Something changed just now, so nothing was started. Check the brief and try again." : result?.reason === "unknown-design" ? "A mockup changed just now, so nothing was started. Check the mockups and try again." : "The brief was not approved. Try again." };
  };
}
