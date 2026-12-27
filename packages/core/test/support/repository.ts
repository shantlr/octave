import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Git without the settings of this computer. It also never packs objects in the background, which could happen in the middle of a test, depending on their hashes. */
export const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-c", "gc.auto=0", "-c", "maintenance.auto=false", "-c", "protocol.file.allow=always", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env["PATH"], HOME: cwd, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  });

export function write(root: string, files: Record<string, string | Buffer>) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

/** A disposable repository whose files are committed. */
export function createRepository(root: string, files: Record<string, string | Buffer>) {
  mkdirSync(root, { recursive: true });
  git(root, "init", "--quiet", "--initial-branch=main");
  write(root, files);
  git(root, "add", "--all");
  git(root, "commit", "--quiet", "--allow-empty", "--message", "Start");
  return root;
}

/** Everything in a folder, with the folder of Git: names, kinds, permissions, times and content. Two equal results mean that nothing was written. */
export function fingerprint(root: string) {
  const entries: Record<string, string> = {};
  const visit = (path: string) => {
    const stats = lstatSync(join(root, path));
    const content = stats.isSymbolicLink() ? readlinkSync(join(root, path)) : stats.isFile() && (stats.mode & 0o400) !== 0 ? createHash("sha256").update(readFileSync(join(root, path))).digest("hex") : "";
    entries[path] = [stats.mode, stats.ino, stats.mtimeMs, stats.size, content].join(" ");
    if (stats.isDirectory()) for (const name of readdirSync(join(root, path))) visit(join(path, name));
  };
  visit("");
  return entries;
}
