import { createHash } from "node:crypto";
import type { IgnoredFiles } from "@octave/contracts";
import { git } from "../worktrees/git.ts";

const maxNames = 20;

/** Folders and files that a tool makes again. Anything else could be the only copy, such as `.env` or a local database. */
const rebuildable = [
  /^(node_modules|bower_components|dist|build|out|target|coverage|\.next|\.nuxt|\.svelte-kit|\.turbo|\.cache|\.parcel-cache|\.vite|\.gradle|\.venv|venv|__pycache__|\.pytest_cache|\.mypy_cache|\.ruff_cache|\.tox|\.pnpm-store|DerivedData|\.nyc_output)$/,
  /^\.DS_Store$|\.(tsbuildinfo|pyc|log|o|class)$/,
];

/** Only names, never contents. A folder that is ignored as a whole counts as one. */
export async function listIgnored(checkout: string): Promise<IgnoredFiles> {
  const { output } = await git(checkout, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]);
  const names = output.split("\0").filter((name) => name !== "").sort();
  const canReturn = (name: string) => name.replace(/\/$/, "").split("/").some((part) => rebuildable.some((pattern) => pattern.test(part)));
  const personal = names.filter((name) => !canReturn(name));
  return {
    rebuildable: names.filter(canReturn).slice(0, maxNames),
    personal: personal.slice(0, maxNames),
    personalCount: personal.length,
    version: createHash("sha256").update(personal.join("\0")).digest("hex").slice(0, 32),
  };
}
