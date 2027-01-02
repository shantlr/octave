const maxListed = 60;

function list(files: readonly string[], count: number) {
  const shown = files.slice(0, maxListed).map((file) => `- ${JSON.stringify(file)}`);
  return [...shown, ...(count > shown.length ? [`- and ${count - shown.length} more`] : [])].join("\n");
}

export function askForCommit({ files, count }: { files: readonly string[]; count: number }, branch: string) {
  return `Commit the listed changes on ${branch} with a clear message. Skip generated artifacts. Don’t modify files or push.

${list(files, count)}`;
}

/** `source`: what to merge, such as `commit 1a2b3c`. */
export function askForResolution(source: string) {
  return `Merge ${source} into this branch only. Resolve the conflicts preserving both changes, run the relevant checks, and commit. Do not push or switch branches.`;
}

export function askForCheck(commonDir: string, checkout: string) {
  return `Check which Git operation is unfinished in this checkout, explain what happened, and recommend how to proceed. Use read-only checks. Don’t make any changes yet.

Repository (Git directory): ${JSON.stringify(commonDir)}
Implementation checkout: ${JSON.stringify(checkout)}`;
}
