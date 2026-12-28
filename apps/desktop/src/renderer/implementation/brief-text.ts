import { artifactLine, type ArtifactReference } from "@octave/contracts";

const start = /^# [^\n]*\n\n(Project: [^\n]*)\n\n## Goal\n\n/;
const artifactsHeading = "\n\n## Artifacts\n\n";

/**
 * An approved brief for someone who reads it below its title. It leaves out what is on screen beside it: the title, the project and
 * the IDs of the mockup. Everything else stays as it was approved.
 */
export function briefText(markdown: string, mockup: ArtifactReference | ArtifactReference[] | undefined) {
  const [head = "", project = ""] = start.exec(markdown) ?? [];
  let text = markdown.slice(head.length).trimEnd();
  const at = text.lastIndexOf(artifactsHeading);
  if (mockup && at >= 0) {
    const others = text.slice(at + artifactsHeading.length).split("\n").filter((line) => !(Array.isArray(mockup) ? mockup : [mockup]).some(page => line === artifactLine(page)));
    text = text.slice(0, at) + (others.length > 0 ? artifactsHeading + others.join("\n") : "");
  }
  // Nothing else on the page names the other projects.
  return project.includes(". Also concerns: ") ? `${text}\n\n${project}` : text;
}
