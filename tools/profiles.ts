import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readProfileMarker } from "../apps/desktop/src/main/profile.ts";
import { developmentProfileId, developmentProfilesFolder } from "./launch.ts";

// This is an inventory only. A missing worktree cannot tell us whether the data is disposable.
const folder = developmentProfilesFolder();
const registered = execFileSync("git", ["worktree", "list", "--porcelain", "-z"], { encoding: "utf8" })
  .split("\0").filter((line) => line.startsWith("worktree ")).map((line) => line.slice(9))
  .filter((path) => existsSync(path)).map((path) => developmentProfileId(path));
console.log(folder);
let unmatched = 0;
let total = 0;
for (const entry of existsSync(folder) ? readdirSync(folder, { withFileTypes: true }) : []) {
  if (!entry.isDirectory()) continue;
  const root = join(folder, entry.name);
  const marker = readProfileMarker(root);
  if (marker?.kind !== "development" || marker.id !== entry.name) continue;
  const known = registered.some((id) => entry.name === id || entry.name.startsWith(id + "-"));
  const size = Number.parseInt(execFileSync("du", ["-sk", root], { encoding: "utf8" }), 10);
  if (!known) unmatched += size;
  total += size;
  console.log(known ? "Registered" : "Unmatched ", (size / 1024).toFixed(1), "MiB", entry.name);
}
console.log((total / 1024).toFixed(1), "MiB total,", (unmatched / 1024).toFixed(1), "MiB unmatched. No files changed.");
