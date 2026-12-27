import { readdir, lstat } from "node:fs/promises";
import { join } from "node:path";
import { approvedMockup, mockupPath } from "../implementations/mockup.ts";
import type { StoredImplementation } from "../implementations/store.ts";
import type { Store } from "../store.ts";
import { WorkingTree, maxImageBytes } from "../review/files.ts";
import { createHash } from "node:crypto";
import type { IgnoredFiles } from "@octave/contracts";
import { git } from "../worktrees/git.ts";

const maxNames = 20;

/** Folders and files that a tool makes again. Anything else could be the only copy, such as `.env` or a local database. */
const rebuildable = [
  /^(node_modules|bower_components|dist|build|out|target|coverage|\.next|\.nuxt|\.svelte-kit|\.turbo|\.cache|\.parcel-cache|\.vite|\.gradle|\.venv|venv|__pycache__|\.pytest_cache|\.mypy_cache|\.ruff_cache|\.tox|\.pnpm-store|DerivedData|\.nyc_output)$/,
  /^\.DS_Store$|\.(tsbuildinfo|pyc|log|o|class)$/,
];

// Exempt only byte-for-byte copies. A collapsed directory must contain nothing else.
async function preserved(checkout: string, store: Store, implementation: StoredImplementation) {
  const { discussionId } = implementation;
  const copies = new Map<string, () => Buffer | undefined>();
  for (const { path, message } of store.images.paths(discussionId)) {
    const name = path.startsWith(checkout + "/") ? path.slice(checkout.length + 1) : path.replace(/^\.\//, "");
    copies.set(name, () => {
      const image = store.images.read(discussionId, message, path);
      return image && Buffer.from(image.data, "base64");
    });
  }
  if (implementation.mockupExported) {
    const html = approvedMockup(store, implementation.scope)?.html;
    if (html) {
      copies.set(mockupPath, () => Buffer.from(html));
      copies.set(".octave/mockups/.gitignore", () => Buffer.from("*\n"));
    }
  }
  const tree = new WorkingTree(checkout, 40, new Map());
  async function verified(name: string): Promise<boolean> {
    if (name.endsWith("/")) {
      if (![...copies.keys()].some(path => path.startsWith(name))) return false;
      const folder = join(checkout, name);
      if (!(await lstat(folder)).isDirectory()) return false;
      const contents = await readdir(folder, { withFileTypes: true });
      for (const item of contents) {
        if (!await verified(name + item.name + (item.isDirectory() ? "/" : ""))) return false;
      }
      return contents.length > 0;
    }
    const expected = copies.get(name)?.();
    if (!expected) return false;
    const file = await tree.read(name, { privateWorkspace: true, withBytes: true, maxBytes: maxImageBytes });
    return file.type === "file" && !!file.bytes?.equals(expected);
  }
  return verified;
}

export async function listIgnored(checkout: string, store: Store, implementation: StoredImplementation): Promise<IgnoredFiles> {
  const { output } = await git(checkout, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]);
  const names = output.split("\0").filter((name) => name !== "").sort();
  const canReturn = (name: string) => name.replace(/\/$/, "").split("/").some((part) => rebuildable.some((pattern) => pattern.test(part)));
  const verified = await preserved(checkout, store, implementation);
  const personal: string[] = [];
  for (const name of names) {
    if (!canReturn(name) && !await verified(name)) personal.push(name);
  }
  return {
    rebuildable: names.filter(canReturn).slice(0, maxNames),
    personal: personal.slice(0, maxNames),
    personalCount: personal.length,
    version: createHash("sha256").update(personal.join("\0")).digest("hex").slice(0, 32),
  };
}
