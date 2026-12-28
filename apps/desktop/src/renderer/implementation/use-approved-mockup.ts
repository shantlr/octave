import { useEffect, useState } from "react";
import { designTitle } from "../studio/preview-document.ts";

export interface ApprovedMockup {
  /** From the page itself, because a design can get another name later. */
  title: string;
  html: string;
  isInteractive: boolean;
}

/** An approved version never changes, so it is read once. */
const known = new Map<string, ApprovedMockup>();

async function read(key: string, revisionId: string, designId?: string) {
  const result = await window.octave.briefs.mockup(revisionId, designId).catch(() => undefined);
  if (result?.status !== "loaded") return null;
  const { html, isInteractive } = result;
  const mockup = { title: result.title ?? designTitle(html), html, isInteractive };
  known.set(key, mockup);
  return mockup;
}

/** The mockup as it was approved with a brief. Undefined while it loads, `null` when it could not be read. */
export function useApprovedMockup(briefId: string, designId?: string) {
  const revisionId = designId ? briefId + "/" + designId : briefId;
  const [loaded, setLoaded] = useState<{ revisionId: string; mockup: ApprovedMockup | null }>();
  useEffect(() => {
    if (known.has(revisionId)) return;
    let isCurrent = true;
    void read(revisionId, briefId, designId).then((mockup) => isCurrent && setLoaded({ revisionId, mockup }));
    return () => {
      isCurrent = false;
    };
  }, [revisionId, briefId, designId]);
  return known.get(revisionId) ?? (loaded?.revisionId === revisionId ? loaded.mockup : undefined);
}
