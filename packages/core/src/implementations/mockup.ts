import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { briefDesign, type BriefRevision, type ImplementationScope } from "@octave/contracts";
import type { Store } from "../store.ts";
import { git } from "../worktrees/git.ts";

// A brief names at most one design. Keep repository paths independent of user input.
export const mockupPath = ".octave/mockups/approved.html";

export function approvedMockup(store: Store, scope: ImplementationScope) {
  if (scope.type !== "brief") return;
  return readyMockup(store, store.briefs.findRevision(scope.revisionId)!);
}

/** The page of the design that a brief names. `isExact`: it is surely the page of the approval. */
export function readyMockup(store: Store, brief: BriefRevision): { html: string | null; isExact: boolean } | undefined {
  const reference = briefDesign(brief);
  if (!reference) return;
  const html = store.briefs.mockup(brief.id);
  if (html !== null) return { html, isExact: true };

  // Older briefs only stored a reference. Never substitute the latest approval.
  const design = reference.revision && store.designs.find(reference.revision);
  if (!design || design.discussionId !== brief.discussionId || design.directionId !== reference.id || !store.designs.wasApproved(design.id)) return { html: null, isExact: false };
  return { html: store.designs.html(design.id) ?? null, isExact: !design.studio };
}

function ensureFile(path: string, content: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) writeFileSync(path, content, { flag: "wx", mode: 0o600 });
  else if (!stat.isFile() || readFileSync(path, "utf8") !== content) throw new Error("Mockup path occupied");
}

/** Setup and the checkout can both supply files. Never follow their links or replace their contents. */
export async function exportMockup(root: string, html: string | null) {
  if (!html) return false;
  try {
    for (const dir of [join(root, ".octave"), join(root, ".octave/mockups")]) {
      const stat = lstatSync(dir, { throwIfNoEntry: false });
      if (!stat) mkdirSync(dir, { mode: 0o700 });
      else if (!stat.isDirectory()) return false;
    }
    ensureFile(join(root, ".octave/mockups/.gitignore"), "*\n");
    await git(root, ["check-ignore", "--", mockupPath]);
    ensureFile(join(root, mockupPath), html);
    return true;
  } catch {
    return false;
  }
}
