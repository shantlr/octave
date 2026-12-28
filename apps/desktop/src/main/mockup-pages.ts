import type { CoreProcess } from "./core-process.ts";

/** What a frame with scripts can show: the current page of a design, or the page that was approved with a brief. */
type MockupPage = { type: "design"; revisionId: string; digest: string } | { type: "ready"; revisionId: string };

/** Undefined for every other address. */
export function mockupPage(url: string): MockupPage | undefined {
  const design = /^octave-studio:\/\/preview\/(studio-[a-f0-9]{64})\/([a-f0-9]{64})$/.exec(url);
  if (design) return { type: "design", revisionId: design[1]!, digest: design[2]! };
  const ready = /^octave-studio:\/\/ready\/([\w-]+)$/.exec(url);
  return ready ? { type: "ready", revisionId: ready[1]! } : undefined;
}

export async function readMockupPage(core: Pick<CoreProcess, "handle">, page: MockupPage) {
  if (page.type === "ready") {
    const result = await core.handle({ type: "brief.mockup", revisionId: page.revisionId });
    return result.status === "loaded" && result.isInteractive ? result.html : undefined;
  }
  const result = await core.handle({ type: "design.get", revisionId: page.revisionId });
  return result.status === "loaded" && result.design.studio?.digest === page.digest ? result.design.html : undefined;
}
