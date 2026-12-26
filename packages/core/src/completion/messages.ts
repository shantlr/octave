const maxListed = 60;

function list(files: readonly string[], count: number) {
  const shown = files.slice(0, maxListed).map((file) => `- ${JSON.stringify(file)}`);
  return [...shown, ...(count > shown.length ? [`- and ${count - shown.length} more`] : [])].join("\n");
}

export function askForCommit({ files, count }: { files: readonly string[]; count: number }, branch: string) {
  return `I looked at the edits that are not committed yet. Commit them on ${branch}, with a message that says what they do.

These are the files that I saw:

${list(files, count)}

Look at each of them first. Edits to code, tests and documents belong in the commit, also when they go beyond the first task or when I made them myself. Leave out only by-products, such as logs, debug output and other files that a tool made. Do not commit anything that is not in this list, and do not change or delete any file. Tell me at the end what you committed, and what you left out and why. Do not push, merge or switch branches.`;
}

/** The person sees this in the draft and sends it. It allows one merge, which the instructions of an implementation otherwise forbid. */
export function askForResolution({ target, commit, files, count }: { target: string; commit: string; files: readonly string[]; count: number }) {
  return `${target} has moved on, and its changes conflict with this branch:

${list(files, count)}

Merge commit ${commit} into the branch of this checkout, resolve the conflicts so that both changes keep their meaning, run the checks that fit, and commit. This is the one merge that I allow. Do not change ${target} itself, do not push, and do not switch branches. Tell me how you resolved each conflict. I review the result again before anything is merged.`;
}
