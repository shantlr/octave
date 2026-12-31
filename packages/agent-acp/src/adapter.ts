import { spawn, type ChildProcessByStdio } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { Readable, Writable } from "node:stream";
import { setTimeout as wait } from "node:timers/promises";
import { ndJsonStream, type AnyMessage, type Stream } from "@agentclientprotocol/sdk/experimental/v2/unstable";

export interface AdapterCommand {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

/** One program between Octave and an agent, with everything it started. */
export interface Adapter {
  stream: Stream;
  /** Missing until the program runs. */
  readonly pid: number | undefined;
  /** Resolves when the program is gone, or could not start. Never rejects. */
  exited: Promise<"exited" | "not-started">;
  /** The last of its error output. Waits a moment for the rest when the program has just ended. Missing when nobody reads it. */
  errorOutput?: () => Promise<string>;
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

/** Ends a program that leads a group of its own, with everything it started. */
export function killGroup(pid: number | undefined) {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // The group is empty.
  }
}

/** Far more than anybody reads, so what is cut off here is never missed. */
const keptErrors = 16_384;

function lastErrors(output: Readable) {
  let text = "";
  let isCut = false;
  const closed = new Promise<void>((resolve) => output.once("close", resolve));
  output.setEncoding("utf8").on("data", (part: string) => {
    text += part;
    if (text.length <= keptErrors) return;
    text = text.slice(-keptErrors);
    isCut = true;
  }).on("error", () => {});
  return async () => {
    await Promise.race([closed, wait(300)]);
    // The first line has lost its beginning, and a part of a key could not be told from a word.
    return isCut ? text.slice(text.indexOf("\n") + 1) : text;
  };
}

/** `keepsErrors` for a program whose error output somebody may need. It can say anything, so it stays in memory. */
export function startAdapter({ command, args, env }: AdapterCommand, cwd: string, { keepsErrors = false } = {}): Adapter {
  // A group of its own lets a forced stop reach the agent below the adapter as well.
  const child = spawn(command, args, { cwd, env: adapterEnvironment(process.env, env), stdio: ["pipe", "pipe", keepsErrors ? "pipe" : "ignore"], detached: true }) as ChildProcessByStdio<Writable, Readable, Readable | null>;
  const errorOutput = child.stderr && lastErrors(child.stderr);
  const exited = new Promise<"exited" | "not-started">((resolve) => {
    child.once("exit", () => resolve("exited"));
    child.once("error", () => resolve(child.pid === undefined ? "not-started" : "exited"));
  });
  // Writing to a program that just ended is reported through `exited`.
  child.stdin.on("error", () => {});
  const kill = () => killGroup(child.pid);
  // Octave can end without a chance to wait. Nothing it started may go on.
  process.once("exit", kill);

  let stopping: Promise<void> | undefined;
  return {
    stream: ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>),
    pid: child.pid,
    exited,
    ...(errorOutput && { errorOutput }),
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

/**
 * An adapter whose command takes a moment to prepare. What is sent meanwhile waits for the program. A preparation that fails
 * starts nothing, and looks like a program that ended at once.
 */
export function startAdapterLater(prepare: (signal: AbortSignal) => Promise<AdapterCommand>, cwd: string): Adapter {
  const input = new TransformStream<AnyMessage, AnyMessage>();
  const output = new TransformStream<AnyMessage, AnyMessage>();
  const stopped = new AbortController();
  let adapter: Adapter | undefined;
  // Either side can be gone first. `exited` says so, and nobody waits for the pipes.
  const drop = () => {};
  const exited = (async () => {
    try {
      const command = await prepare(stopped.signal);
      stopped.signal.throwIfAborted();
      adapter = startAdapter(command, cwd);
    } catch {
      input.readable.cancel().catch(drop);
      output.writable.close().catch(drop);
      return "exited" as const;
    }
    input.readable.pipeTo(adapter.stream.writable).catch(drop);
    adapter.stream.readable.pipeTo(output.writable).catch(drop);
    return adapter.exited;
  })();
  return {
    stream: { writable: input.writable, readable: output.readable },
    get pid() {
      return adapter?.pid;
    },
    exited,
    stop: async () => {
      stopped.abort();
      await adapter?.stop();
      await exited;
    },
  };
}
