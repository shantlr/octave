import { execFileSync } from "node:child_process";
import { developmentProfilesFolder } from "./launch.ts";
import { inventory } from "./profile-cleanup.ts";

console.log(developmentProfilesFolder());
let eligible = 0;
let total = 0;
for (const { id, root, status } of inventory()) {
  const size = Number.parseInt(execFileSync("du", ["-sk", root], { encoding: "utf8" }), 10);
  if (status === "Eligible") eligible += size;
  total += size;
  console.log(status.padEnd(16), (size / 1024).toFixed(1), "MiB", id);
}
console.log((total / 1024).toFixed(1), "MiB total,", (eligible / 1024).toFixed(1), "MiB eligible. No files changed.");
