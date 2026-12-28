import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Stands in for `tools/update-app.ts` in a made-up checkout. It goes on when a file with the name of the next step appears,
 * and never builds or replaces an app. The real one takes a minute and restarts the installed Octave.
 */
const program = `
import { existsSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
const file = process.env.OCTAVE_UPDATE_FILE;
const write = (record) => { writeFileSync(file + ".demo", JSON.stringify(record)); renameSync(file + ".demo", file); };
const until = async (name) => { while (!existsSync("steps/" + name)) await wait(25); };
writeFileSync("steps/environment.json", JSON.stringify(process.env));
console.log("Started");
setTimeout(() => process.exit(9), 50_000);
for (const phase of ["building", "verifying", "restarting"]) {
  await until(phase);
  write({ phase, pid: process.pid, revision: process.argv[2] });
}
await until("end");
rmSync(file);
process.exit(0);
`;

/** A small repository on main, with a commit that is installed and two newer ones. */
export function updateCheckout(folder: string) {
  mkdirSync(join(folder, "steps"), { recursive: true });
  const checkout = realpathSync(folder);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", checkout, "-c", "user.name=Sample", "-c", "user.email=sample@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8" }).trim();
  const commit = (subject: string) => {
    git("commit", "--quiet", "--allow-empty", "-m", subject);
    return git("rev-parse", "HEAD");
  };
  git("init", "--quiet", "--initial-branch=main");
  writeFileSync(join(checkout, ".gitignore"), "steps/\n");
  writeFileSync(join(checkout, "update.mjs"), program);
  writeFileSync(join(checkout, "package.json"), JSON.stringify({ name: "sample-app", private: true, scripts: { "update:app": "node update.mjs $(git rev-parse HEAD)" } }));
  git("add", ".");
  const installed = commit("Start the sample app").slice(0, 10);
  commit("Improve session titles");
  const main = commit("Use the custom select");
  return {
    checkout, installed, main, git, commit,
    /** Lets the program take its next step. */
    go: (step: "building" | "verifying" | "restarting" | "end") => writeFileSync(join(checkout, "steps", step), ""),
    hasStarted: () => existsSync(join(checkout, "steps/environment.json")),
  };
}
