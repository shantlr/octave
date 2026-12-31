import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { SshCommands, type SshOptions } from "../packages/core/src/runners/ssh.ts";

export const source = readFileSync(new URL("../packages/core/src/runners/worker.py", import.meta.url), "utf8");
export const encode = (text: string) => Buffer.from(text).toString("base64");

export function connect(config: string, admin: (command: string) => string, options: SshOptions = {}) {
  const clients = new Map<string, SshCommands>();
  /** As in the desktop: one for each storage folder. */
  const at = (storage: string | null = null, content = source) => {
    const key = storage + content;
    if (!clients.has(key)) clients.set(key, new SshCommands("fixture", content, { ...options, config, storage }));
    return clients.get(key)!;
  };
  const home = at();
  const exists = (path: string) => admin(`test -e '${path}' && echo yes || echo no`) === "yes";
  const list = (path: string) => admin(`ls -A '${path}' 2>/dev/null || true`).split("\n").filter(Boolean);
  async function finished(client: SshCommands, id: string) {
    for (let attempt = 0; attempt < 900; attempt++) {
      const status = await client.status(id);
      if (status && status.state !== "running") return { ...status, output: status.events.map(event => event.text).join("") };
      await delay(100);
    }
    throw Error("No outcome for " + id);
  }
  async function run(client: SshCommands, session: string, command: string) {
    const id = "run-" + crypto.randomUUID();
    await client.start({ id, session, command });
    const result = await finished(client, id);
    assert.equal(result.state, "completed", command + "\n" + result.output);
    return result.output;
  }

  return { clients, at, home, exists, list, finished, run };
}

export function sampleRepository(folder: string) {
  // The data of Octave has no place in a repository.
  const directory = join(folder, "repository");
  mkdirSync(directory);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: directory, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.name", "Sample");
  git("config", "user.email", "sample@example.invalid");
  writeFileSync(join(directory, ".gitignore"), "/*\n!/sample.txt\n!/result.txt\n!/package.json\n!/.gitignore\n");
  writeFileSync(join(directory, "sample.txt"), "original\n");
  writeFileSync(join(directory, "package.json"), JSON.stringify({ name: "sample", version: "1.0.0", private: true, dependencies: { "is-number": "7.0.0" } }) + "\n");
  git("add", ".");
  git("commit", "-qm", "root");
  const commit = git("rev-parse", "HEAD");
  return { git, commit, repository: directory };
}
