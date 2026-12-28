import type { ChangedFileStatus, CodeCommentState, FileContent, FileProblem, RepositoryProblem, ReviewBase, ReviewNotice, ReviewView } from "@octave/contracts";

export const viewNames: Record<ReviewView, string> = { unified: "Unified", split: "Side by side", current: "Current" };

/** The letter in the tree, and what it says when it is read out. */
export const statuses: Record<ChangedFileStatus, { letter: string; name: string }> = {
  new: { letter: "A", name: "New" },
  changed: { letter: "M", name: "Changed" },
  deleted: { letter: "D", name: "Deleted" },
  renamed: { letter: "R", name: "Renamed" },
  conflicted: { letter: "!", name: "Conflict" },
  "index-only": { letter: "S", name: "Staged only" },
  unavailable: { letter: "?", name: "Not readable" },
};

export const repositoryProblems: Record<RepositoryProblem | "unknown-repository" | "unknown-turn", string> = {
  missing: "The folder is not there any more. It was moved, renamed or deleted, or its disk is not connected.",
  "not-a-repository": "This folder is not a Git working tree.",
  "git-missing": "Git was not found on this computer.",
  "not-trusted": "Git does not trust this folder, because it belongs to another user of this computer.",
  failed: "Git could not read this repository.",
  "workspace-unavailable": "The checkout of this implementation cannot be used now. Its discussion says why.",
  "unknown-turn": "The changes of this turn are not kept any more.",
  "unknown-repository": "This repository does not belong to the project any more.",
};

const fileProblems: Record<FileProblem, string> = {
  "no-permission": "Octave has no permission to read this file.",
  "behind-link": "A folder on the way to this file is a link. Octave does not follow links.",
  "special-file": "This is not an ordinary file, so it is not read.",
  repository: "This is a repository of its own. Add it to the project to review it.",
  "missing-object": "Git does not have this version on this computer.",
  "unreadable-name": "The name of this file cannot be shown as text.",
  changing: "This file is being replaced at the moment.",
};

export const notices: Record<ReviewNotice, string> = {
  "partly-staged": "Part of this is staged. You see the working tree, with all changes.",
  mode: "The permission to run this file changed.",
  type: "One side is a link. Its target is shown as text.",
  "line-endings": "The line endings changed. That is not marked in the lines.",
  "final-newline": "The line break at the end of the file changed.",
  encoding: "This file is not UTF-8, so some characters may look wrong.",
  "lfs-pointer": "The committed version is only the Git LFS pointer of this file.",
};

export const commentStates: Record<Exclude<CodeCommentState, "current">, string> = {
  "file-changed": "The file changed since then. These lines are the same.",
  "lines-changed": "These lines moved or changed since then.",
  unavailable: "The file is not there any more, or cannot be read.",
};

export function describeSize(bytes: number) {
  const [value, unit] = bytes < 1000 ? [bytes, "B"] : bytes < 1_000_000 ? [bytes / 1000, "KB"] : [bytes / 1_000_000, "MB"];
  return `${value.toLocaleString("en", { maximumFractionDigits: 1 })} ${unit}`;
}

/** Why a side has no lines. Undefined when it has some, or when it is simply not there. */
export function explainContent(content: FileContent) {
  switch (content.type) {
    case "binary":
      return `Binary file, ${describeSize(content.bytes)}.`;
    case "large":
      return `Too large to show, ${describeSize(content.bytes)}.`;
    case "unavailable":
      return fileProblems[content.reason];
    default:
      return undefined;
  }
}

export const sideNames = { original: "Original", current: "Current" };

export const nameBase = ({ name, commit }: ReviewBase) => `${name} ${commit.slice(0, 7)}`;
