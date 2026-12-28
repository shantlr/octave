import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { briefDesigns, type BriefRevision, type ImplementationScope } from "@octave/contracts";
import type { Store } from "../store.ts";
import { git } from "../worktrees/git.ts";

// Keep repository paths independent of user input.
export const mockupPath = ".octave/mockups/approved.html";

export function approvedMockup(store: Store, scope: ImplementationScope) {
  if (scope.type !== "brief") return;
  const brief = store.briefs.findRevision(scope.revisionId)!;
  const references = briefDesigns(brief);
  if (!references.length) return;
  return references.map(reference => readyMockup(store, brief, reference.revision!)!);
}

/** The page of the design that a brief names. `isExact`: it is surely the page of the approval. */
export function readyMockup(store: Store, brief: BriefRevision, designId?: string): { title?: string; html: string | null; isExact: boolean } | undefined {
  const references = briefDesigns(brief);
  const index = designId ? references.findIndex(d => d.revision === designId) : 0;
  const reference = references[index];
  if (!reference) return;
  const page = store.briefs.page(brief.id, reference.revision!);
  if (page) return { html: page.html, ...(references.length > 1 && { title: page.title }), isExact: true };
  if (references.length > 1) return { html: null, isExact: false };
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
export const pagePath = (index: number) => index ? `.octave/mockups/approved-${index + 1}.html` : mockupPath;

export async function exportMockup(root: string, html: string | null, index = 0) {
  const path = pagePath(index);
  if (!html) return false;
  try {
    for (const dir of [join(root, ".octave"), join(root, ".octave/mockups")]) {
      const stat = lstatSync(dir, { throwIfNoEntry: false });
      if (!stat) mkdirSync(dir, { mode: 0o700 });
      else if (!stat.isDirectory()) return false;
    }
    ensureFile(join(root, ".octave/mockups/.gitignore"), "*\n");
    await git(root, ["check-ignore", "--", path]);
    ensureFile(join(root, path), html);
    return true;
  } catch {
    return false;
  }
}
