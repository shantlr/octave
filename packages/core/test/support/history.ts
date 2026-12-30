import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { git } from "./repository.ts";

export interface SampleCommit {
  /** Also its subject, unless there is one. */
  id: string;
  subject?: string;
  parents?: string[];
  /** Minutes before now. */
  age: number;
  files?: string[];
}

/** Adds commits with exact dates and parents, and points refs at them. `refs` maps a full name to the ID of a commit. Later calls can continue from IDs of earlier ones through `known`. */
export function writeHistory(root: string, commits: SampleCommit[], refs: Record<string, string>, known: Record<string, string> = {}, author = "Robin Sample") {
  const now = Math.floor(Date.now() / 1000);
  const marks = new Map(commits.map(({ id }, index) => [id, `:${index + 1}`]));
  const at = (id: string) => marks.get(id) ?? known[id]!;
  const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}\n`;
  const input = commits.map(({ id, subject = id, parents = [], age, files = [`${id}.txt`] }) => {
    const [first, ...others] = parents;
    return [
      `commit refs/sample/writing\nmark ${marks.get(id)}\ncommitter ${author} <robin@example.com> ${now - age * 60} +0000\n${data(subject)}`,
      first ? `from ${at(first)}\n` : "",
      ...others.map((parent) => `merge ${at(parent)}\n`),
      ...files.map((path) => `M 100644 inline ${path}\n${data(`${id}\n`)}`),
      "\n",
      // A commit without a parent would otherwise continue the one before.
      "reset refs/sample/writing\n\n",
    ].join("");
  }).join("");
  const resets = Object.entries(refs).map(([ref, id]) => `reset ${ref}\nfrom ${at(id)}\n\n`).join("");
  const answers = commits.map(({ id }) => `get-mark ${marks.get(id)}\n`).join("");
  const output = execFileSync("git", ["fast-import", "--quiet", "--force"], { cwd: root, input: input + resets + answers, encoding: "utf8", env: { PATH: process.env["PATH"], HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
  const hashes = output.trim().split("\n");
  return { ...known, ...Object.fromEntries(commits.map(({ id }, index) => [id, hashes[index]!])) };
}

const day = 24 * 60;

/** Main with a merged side branch, an open one, and a remote that gets one more commit with `publish`. */
export function createHistory(root: string, remote: string) {
  mkdirSync(root, { recursive: true });
  git(root, "init", "--quiet", "--initial-branch=main");
  const known = writeHistory(root, [
    { id: "settings", subject: "Add project settings", age: 3 * day, files: ["project-page.tsx"] },
    { id: "group", subject: "Group discussions by project", parents: ["settings"], age: 2 * day, files: ["sidebar.tsx"] },
    { id: "summary", subject: "Update merge summary", parents: ["group"], age: day, files: ["merge.tsx"] },
    { id: "collapsed", subject: "Remember collapsed projects", parents: ["group"], age: 300, files: ["workspace-state.ts"] },
    { id: "icons", subject: "Align project icons", parents: ["collapsed"], age: 180, files: ["style.css"] },
    { id: "keyboard", subject: "Add keyboard navigation", parents: ["icons"], age: 120, files: ["sidebar.tsx", "sidebar.css"] },
    { id: "merge", subject: "Merge sidebar into main", parents: ["summary", "keyboard"], age: 60, files: ["sidebar.tsx", "sidebar.css", "style.css", "workspace-state.ts"] },
    { id: "removal", subject: "Show worktree removal status", parents: ["summary"], age: 24, files: ["merge.tsx"] },
    { id: "width", subject: "Keep the sidebar width on restart", parents: ["merge"], age: 8, files: ["sidebar.tsx"] },
  ], { "refs/heads/main": "width", "refs/heads/sidebar": "keyboard", "refs/heads/cleanup": "removal" });
  git(root, "reset", "--quiet", "--hard");
  mkdirSync(remote, { recursive: true });
  git(remote, "init", "--quiet", "--bare", "--initial-branch=main");
  // A push would start maintenance here in the background, still writing when the test deletes the folder. The settings of `git` do not reach this side.
  git(remote, "config", "receive.autogc", "false");
  git(root, "remote", "add", "origin", remote);
  git(root, "push", "--quiet", "origin", `${known["merge"]}:refs/heads/main`);
  git(root, "update-ref", "refs/remotes/origin/main", known["merge"]!);
  git(root, "config", "branch.main.remote", "origin");
  git(root, "config", "branch.main.merge", "refs/heads/main");
  const publish = () => writeHistory(remote, [{ id: "notes", subject: "Update the release notes", parents: ["merge"], age: 3, files: ["CHANGELOG.md"] }], { "refs/heads/main": "notes" }, known);
  return { root, remote, commits: known, publish };
}
