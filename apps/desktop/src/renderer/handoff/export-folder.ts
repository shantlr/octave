import type { BriefResults } from "@octave/contracts";
import { prepareDesign } from "../studio/preview-document.ts";

const problems = {
  cancelled: "",
  failed: "Could not write the folder. Nothing was exported. Choose another place.",
  "missing-design": "The design of this brief could not be read, so nothing was exported.",
  "unknown-brief": "This brief could not be read, so nothing was exported.",
};

function describe(result: BriefResults["brief.export-folder"]) {
  if (result.status === "saved") return `Saved in the folder ${result.folder}`;
  if (result.status === "incomplete") return `The export failed and left the folder ${result.folder} behind. Check it and try again.`;
  return problems[result.status === "rejected" ? result.reason : result.status];
}

/** The design goes through the same clean-up as an export from the Studio, which needs the parser of a page. The main process takes the rest from the core. */
export async function exportFolder(revisionId: string) {
  try {
    const read = await window.octave.briefs.bundle(revisionId);
    if (read.status === "rejected") return describe(read);
    const { design, designs } = read.bundle;
    return describe(await window.octave.briefs.exportFolder(revisionId, designs?.map(d => ({ revisionId: d.id, html: prepareDesign(d.html).file })) ?? (design && { revisionId: design.id, html: prepareDesign(design.html).file })));
  } catch {
    return problems.failed;
  }
}
