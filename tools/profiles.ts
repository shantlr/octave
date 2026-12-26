import { execFileSync } from "node:child_process";
import { developmentProfilesFolder } from "./launch.ts";
import { inventory } from "./profile-cleanup.ts";

console.log(developmentProfilesFolder());
let eligible = 0;
let total = 0;
let cacheSize = 0;
const sizeKiB = (path: string) => Number.parseInt(execFileSync("du", ["-sk", path], { encoding: "utf8" }), 10);
for (const { id, root, status, cachePaths } of inventory()) {
  const size = sizeKiB(root);
  const cache = cachePaths.reduce((sum, path) => sum + sizeKiB(path), 0);
  cacheSize += cache;
  if (status === "Eligible") eligible += size;
  total += size;
  console.log(status.padEnd(16), (size / 1024).toFixed(1), "MiB", id, cache ? `(${(cache / 1024).toFixed(1)} MiB cache eligible)` : "");
}
console.log((total / 1024).toFixed(1), "MiB total,", (eligible / 1024).toFixed(1), "MiB eligible for Trash,", (cacheSize / 1024).toFixed(1), "MiB cache eligible. No files changed.");
