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

async function read(revisionId: string) {
  const result = await window.octave.briefs.mockup(revisionId).catch(() => undefined);
  if (result?.status !== "loaded") return null;
  const { html, isInteractive } = result;
  const mockup = { title: designTitle(html), html, isInteractive };
  known.set(revisionId, mockup);
  return mockup;
}

/** The mockup as it was approved with a brief. Undefined while it loads, `null` when it could not be read. */
export function useApprovedMockup(revisionId: string) {
  const [loaded, setLoaded] = useState<{ revisionId: string; mockup: ApprovedMockup | null }>();
  useEffect(() => {
    if (known.has(revisionId)) return;
    let isCurrent = true;
    void read(revisionId).then((mockup) => isCurrent && setLoaded({ revisionId, mockup }));
    return () => {
      isCurrent = false;
    };
  }, [revisionId]);
  return known.get(revisionId) ?? (loaded?.revisionId === revisionId ? loaded.mockup : undefined);
}
