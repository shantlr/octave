import { mkdir, open, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import type { BriefBundle } from "@octave/contracts";

/** No name comes from a title or a label. A link in the overview can count on them, and nothing in them has to be made safe. */
const names = { folder: "octave-handoff", brief: "brief.md", design: "design.html", overview: "index.html" } as const;
const maxFolders = 1000;

const hasCode = (error: unknown, code: string) => (error as NodeJS.ErrnoException).code === code;
const escape = (text: string) => text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

/** Says what is in the folder and which revisions they are. Every link is relative, so the folder can move. */
const fileName = (index: number) => index ? `design-${index + 1}.html` : names.design;

export function renderOverview({ brief, design, designs }: BriefBundle) {
  const row = (name: string, value: string) => `<dt>${name}</dt><dd>${escape(value)}</dd>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Handoff: ${escape(brief.title)}</title>
<style>
body { max-width: 640px; margin: 48px auto; padding: 0 24px; font: 16px/1.5 system-ui, sans-serif; color: #202139; }
dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 16px; font-size: 14px; }
dt { color: #62647c; }
dd { margin: 0; overflow-wrap: anywhere; }
</style>
</head>
<body>
<h1>${escape(brief.title)}</h1>
<h2><a href="${names.brief}">Brief</a></h2>
<dl>${row("Version", `Ready ${brief.number}`)}${row("Revision", brief.id)}${row("Approved", brief.approvedAt)}</dl>
${
  design
    ? (designs ?? [design]).map((design, index) => `<h2><a href="${fileName(index)}">Design</a></h2>
<dl>${row("Version", `${design.label}, ${design.title}`)}${row("Design", design.directionId)}${row("Revision", design.id)}</dl>`).join("\n")
    : "<p>This brief has no design.</p>"
}
</body>
</html>
`;
}

/** A folder that was not there before, so nothing in it can belong to anyone else. */
async function makeFolder(parent: string) {
  for (let number = 1; number <= maxFolders; number += 1) {
    const folder = number === 1 ? names.folder : `${names.folder}-${number}`;
    try {
      await mkdir(join(parent, folder));
      return folder;
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
    }
  }
  throw new Error("Too many folders");
}

/**
 * Writes an approved brief and its design into a new folder. `page` is what the Studio exports for that design.
 * The overview comes last, so a folder with one is complete. After a failure, only what was made here is removed.
 */
export async function writeHandoffFolder(parent: string, bundle: BriefBundle, page: string | string[] | null): Promise<{ status: "saved" | "incomplete"; folder: string } | { status: "failed" }> {
  const pages = Array.isArray(page) ? page : page === null ? [] : [page];
  const files: [string, string][] = [[names.brief, bundle.brief.markdown], ...pages.map((html, index): [string, string] => [fileName(index), html]), [names.overview, renderOverview(bundle)]];
  const made: string[] = [];
  let folder: string | undefined;
  try {
    folder = await makeFolder(parent);
    for (const [name, text] of files) {
      const path = join(parent, folder, name);
      const file = await open(path, "wx");
      made.push(path);
      try {
        await file.writeFile(text);
      } finally {
        await file.close();
      }
    }
    return { status: "saved", folder };
  } catch {
    if (folder === undefined) return { status: "failed" };
    try {
      for (const path of made) await rm(path, { force: true });
      await rmdir(join(parent, folder));
      return { status: "failed" };
    } catch (error) {
      // It can be gone already, for example together with its disk.
      return hasCode(error, "ENOENT") ? { status: "failed" } : { status: "incomplete", folder };
    }
  }
}
