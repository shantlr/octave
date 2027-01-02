import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import { maxTests } from "../packages/agent-acp/src/ledger.ts";
import { fail, newId, repositoryRoot } from "./launch.ts";
import { collectSleep, tellSleep } from "./test-sleep.ts";

/**
 * Several live tests side by side. The shared ledger decides how many talk to an agent at once, also with other worktrees.
 *
 *     pnpm live:all desktop memory "implementation --auto"
 *     pnpm live:all desktop memory --rehearse
 */
const isRehearsal = process.argv.includes("--rehearse");
const jobs = process.argv.slice(2).filter((job) => job !== "--rehearse");
const { scripts } = JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8")) as { scripts: Record<string, string> };
const known = Object.keys(scripts).flatMap((name) => (name.startsWith("live:") && name !== "live:all" ? [name.slice(5)] : []));
const wrong = jobs.find((job) => !known.includes(job.split(" ")[0]!));
if (jobs.length === 0 || wrong !== undefined) fail(`${wrong === undefined ? "Name the live tests" : `Unknown live test: ${wrong}`}. There are ${known.join(", ")}.`);

// Somebody reads these after the run, so they are beside the other reports and go with the checkout.
const folder = join(repositoryRoot, "test-reports", `live-${newId()}`);
mkdirSync(folder, { recursive: true });
const waiting = jobs.entries();
let failures = 0;
const sleep: string[] = [];
async function work() {
  for (const [index, job] of waiting) {
    const [name, ...options] = job.split(" ");
    const log = join(folder, `${index + 1}-${job.replaceAll(/[^a-z]+/g, "-")}.log`);
    const output = createWriteStream(log);
    const startedAt = Date.now();
    const collected = collectSleep();
    const child = spawn("pnpm", [`live:${name}`, ...options, ...(isRehearsal ? ["--rehearse"] : [])], { cwd: repositoryRoot, env: collected.env, stdio: ["ignore", "pipe", "pipe"] });
    for (const stream of [child.stdout, child.stderr]) stream.pipe(output, { end: false });
    const code = await new Promise((resolve) => child.once("close", resolve));
    output.end();
    await finished(output);
    if (code !== 0) failures += 1;
    sleep.push(...collected.take().map((notice) => `${job}: ${notice}`));
    console.log(`${code === 0 ? "ok    " : "FAILED"} ${job}, ${Math.round((Date.now() - startedAt) / 1000)} s, ${log}`);
  }
}
await Promise.all(Array.from({ length: maxTests }, work));
for (const notice of sleep) tellSleep(notice);
process.exitCode = failures === 0 ? 0 : 1;
