import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { trackedFolder } from "../../../../tools/run-folders.ts";
import { slowNetwork } from "../../../../tools/slow-network.ts";
import type { SharedFiles } from "../../src/runners/command.ts";
import { SshCommands } from "../../src/runners/ssh.ts";
import { makeKeys, sshServer } from "./ssh-server.ts";

const source = readFileSync(join(import.meta.dirname, "../../src/runners/worker.py"), "utf8");

/**
 * A runner on this Mac: the real worker behind a real SSH server, with a home folder of its own. For what does not depend on
 * Linux, without agents. The network in between can be slowed down, silenced and cut.
 */
export async function localRunner() {
  const folder = trackedFolder("/tmp", "octave-runner-");
  const home = join(folder, "home");
  mkdirSync(home);
  makeKeys(folder);
  const server = await sshServer(folder, "runner", `SetEnv HOME=${home}`);
  const network = await slowNetwork({ config: server.config, directory: folder });
  const host = new SshCommands("fixture", source, { config: network.config });
  const root = join(home, ".octave-runner");
  return {
    folder, home, root, network, host,
    config: network.config,
    /** Puts the last commit of a repository of this Mac there. A discussion also gets the folder in which its agent works. */
    async session(session: string, repository: string, { isImplementation = false, files = {} }: { isImplementation?: boolean; files?: Record<string, string> } = {}) {
      const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repository, encoding: "utf8" }).trim();
      await host.checkout("sample", session, repository, commit, isImplementation);
      const next: SharedFiles = Object.fromEntries(Object.entries(files).map(([name, text]) => [name, Buffer.from(text).toString("base64")]));
      if (!isImplementation) await host.brainstorm(session, { expected: {}, next });
      return { project: join(root, `session-${session}`), workspace: join(root, `brainstorm-${session}`) };
    },
    close() {
      network.close();
      server.child.kill();
      rmSync(folder, { recursive: true, force: true });
    },
  };
}
