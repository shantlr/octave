import type { CoreProcess } from "./core-process.ts";

type MockupResource =
  | { type: "design"; revisionId: string; digest: string; path: string }
  | { type: "ready"; revisionId: string; designId?: string };

export function mockupResource(url: string): MockupResource | undefined {
  const design = /^octave-studio:\/\/preview\/(studio-[a-f0-9]{64})\/([a-f0-9]{64})\/([^?#]+)/.exec(url);
  if (design) return { type: "design", revisionId: design[1]!, digest: design[2]!, path: design[3]! };
  const ready = /^octave-studio:\/\/ready\/([\w-]+)(?:\/(studio-[a-f0-9]{64}))?$/.exec(url);
  return ready ? { type: "ready", revisionId: ready[1]!, ...(ready[2] && { designId: ready[2] }) } : undefined;
}

/** Frames may navigate to pages only. Images are subresources of a Studio page. */
export function mockupPage(url: string) {
  const resource = mockupResource(url);
  return resource?.type === "ready" || (resource?.type === "design" && !/[?#]/.test(url) && /^(?:[\w-]+\/)+index\.html$/.test(resource.path));
}

export async function readMockupResource(core: Pick<CoreProcess, "handle" | "studioPreview">, resource: MockupResource) {
  if (resource.type === "ready") {
    const result = await core.handle({ type: "brief.mockup", revisionId: resource.revisionId, ...(resource.designId && { designId: resource.designId }) });
    return result.status === "loaded" && result.isInteractive ? result.html : undefined;
  }
  return core.studioPreview(resource.revisionId, resource.digest, resource.path);
}
