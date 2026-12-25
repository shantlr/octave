import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { Readable, Writable } from "node:stream";
import { ndJsonStream, type Stream } from "@agentclientprotocol/sdk/experimental/v2/unstable";

export interface AdapterCommand {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

/** One program between Octave and an agent, with everything it started. */
export interface Adapter {
  stream: Stream;
  pid: number | undefined;
  /** Resolves when the program is gone, or could not start. Never rejects. */
  exited: Promise<"exited" | "not-started">;
  stop(): Promise<void>;
}

/** Everything else stays out. Above all no provider key, because that would send a bill instead of using the subscription. */
const inheritedVariables = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR"];

export function adapterEnvironment(source: NodeJS.ProcessEnv, extra: Record<string, string> = {}) {
  const inherited = inheritedVariables.flatMap((name) => (source[name] === undefined ? [] : [[name, source[name]]]));
  return { ...Object.fromEntries(inherited), ...extra } as Record<string, string>;
}

/** Finds the program of an installed adapter. `from` is a file whose package depends on it. */
export function installedAdapter(packageName: string, from: string): AdapterCommand {
  // Codex exports nothing, so its package.json is reached through the folders that Node would search.
  const require = createRequire(from);
  for (const folder of require.resolve.paths(packageName) ?? []) {
    try {
      const file = join(folder, packageName, "package.json");
      const { bin } = require(file) as { bin: Record<string, string> };
      const script = join(dirname(file), Object.values(bin)[0]!);
      // Inside Electron this is not Node. The adapters start their agents the same way, so the whole tree needs the variable.
      return { command: process.execPath, args: [script], ...(process.versions["electron"] && { env: { ELECTRON_RUN_AS_NODE: "1" } }) };
    } catch {
      // Not in this folder.
    }
  }
  throw new Error(`${packageName} is not installed`);
}

const stopTimeout = 5000;

export function startAdapter({ command, args, env }: AdapterCommand, cwd: string): Adapter {
  // A group of its own lets a forced stop reach the agent below the adapter as well.
  const child = spawn(command, args, { cwd, env: adapterEnvironment(process.env, env), stdio: ["pipe", "pipe", "ignore"], detached: true });
  const exited = new Promise<"exited" | "not-started">((resolve) => {
    child.once("exit", () => resolve("exited"));
    child.once("error", () => resolve(child.pid === undefined ? "not-started" : "exited"));
  });
  // Writing to a program that just ended is reported through `exited`.
  child.stdin.on("error", () => {});
  const kill = () => {
    if (child.pid === undefined) return;
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // The group is empty.
    }
  };
  // Octave can end without a chance to wait. Nothing it started may go on.
  process.once("exit", kill);

  let stopping: Promise<void> | undefined;
  return {
    stream: ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>),
    pid: child.pid,
    exited,
    /** Ends the input first. Codex holds a session until its own server has stopped, and a kill would leave that behind. */
    stop: () =>
      (stopping ??= (async () => {
        child.stdin.end();
        const timer = setTimeout(kill, stopTimeout);
        await exited;
        clearTimeout(timer);
        kill();
        process.off("exit", kill);
      })()),
  };
}
