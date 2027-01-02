import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RunnerFiles } from "../packages/core/src/review/runner-files.ts";
import { SshCommands } from "../packages/core/src/runners/ssh.ts";
import { withVps } from "./vps-fixture.ts";

// The files of a session on a Linux runner, in the home folder and on a second disk. `runner-files.test.ts` has the cases that do
// not depend on the system, with the same worker on this Mac.
const source = readFileSync(new URL("../packages/core/src/runners/worker.py", import.meta.url), "utf8");

await withVps(async ({ config, directory, admin }) => {
  const repository = join(directory, "sample");
  mkdirSync(repository);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Sample", "-c", "user.email=sample@example.invalid", ...args], { cwd: repository, encoding: "utf8" }).trim();
  writeFileSync(join(repository, "total.ts"), "committed\n");
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "Start");
  const commit = git("rev-parse", "HEAD");
  const user = (command: string) => admin(`su runner -c '${command}'`);
  admin("install -d -o runner -m 700 /data/runner");

  let count = 0;
  for (const storage of [null, "/data/runner"]) {
    const host = new SshCommands("fixture", source, { config, storage });
    if (storage) assert.equal((await new SshCommands("fixture", source, { config }).chooseStorage(storage)).status, "accepted");
    const sessions = [`work${++count}`, `other${count}`] as const;
    const [work, other] = sessions;
    for (const session of sessions) await host.checkout("sample", session, repository, commit, true);
    const files = new RunnerFiles({ placeOf: (session) => ({ runner: "fixture", session, storage }) }, { resolve: () => host, prepare: async () => {} }, new AbortController().signal);
    const target = (path: string) => ({ path, names: ["sample"] });
    const found = await files.locate(work, target("total.ts"));
    assert.ok(found.status === "found", JSON.stringify(found));
    const folder = found.path.slice(0, -"/total.ts".length);
    user(`cd ${folder} && echo edited > total.ts && mkdir -p reports/deep closed && echo ä > reports/größe.txt && mkfifo pipe && ln -s reports linked && ln -s /etc/passwd out && ln -s ../session-${other} elsewhere && head -c 9000000 /dev/urandom > large.bin && echo x > closed/file && chmod 0 closed`);

    const preview = (path: string) => files.preview(work, target(path));
    assert.deepEqual(await preview("total.ts"), { type: "text", text: "edited\n" });
    assert.deepEqual(await files.preview(other, target("total.ts")), { type: "text", text: "committed\n" });
    assert.deepEqual(await preview("linked/größe.txt"), { type: "text", text: "ä\n" });
    assert.deepEqual(await files.folder(work, target("reports")), { status: "loaded", files: ["größe.txt"], folders: ["deep"], omitted: 0 });
    for (const [path, problem] of [["pipe", "special-file"], ["out", "outside"], ["elsewhere/total.ts", "outside"], ["/etc/passwd", "outside"], ["/proc/self/environ", "outside"], [".git", "outside"], ["closed/file", "no-permission"], ["gone", "missing"], ["Total.ts", "missing"]] as const) {
      assert.deepEqual(await preview(path), { type: "runner-problem", problem }, path);
    }

    const to = join(directory, `copy-${count}`);
    assert.ok("identity" in (await files.fetch(work, target("large.bin"), to)));
    const digest = (output: string) => output.split(" ")[0];
    assert.equal(digest(execFileSync("shasum", ["-a", "256", to], { encoding: "utf8" })), digest(user(`sha256sum ${folder}/large.bin`)));

    const piece = await files.part(work, target("large.bin"), { offset: 8_999_990, limit: 512 * 1024 });
    assert.ok("bytes" in piece && piece.size === 9_000_000 && Buffer.from(piece.bytes, "base64").equals(readFileSync(to).subarray(8_999_990)), "The end of a file, as a player asks for it");

    // An agent that swaps a folder for a link all the time never gets a file from outside into a preview.
    const secret = randomBytes(8).toString("hex");
    user(`mkdir -p ~/private ${folder}/swap && echo ${secret} > ~/private/note && echo mine > ${folder}/swap/note`);
    user(`cd ${folder} && (timeout 20 sh -c "while :; do mv swap kept; ln -s ~/private swap; rm swap; mv kept swap; done" > /dev/null 2>&1 &)`);
    const answers = new Set<string>();
    for (let attempt = 0; attempt < 60; attempt++) answers.add(JSON.stringify(await preview("swap/note")));
    assert.ok(![...answers].some((answer) => answer.includes(secret)), [...answers].join());
    assert.ok(answers.size > 1, "The folder was swapped while it was read: " + [...answers].join());
    console.log(storage ?? "home folder", "passed", [...answers].join(" "));
  }
}, "storage");
