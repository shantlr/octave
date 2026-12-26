import { spawn } from "node:child_process";
import { OwnedProcesses } from "./owned-processes.ts";

/** Only the end of what a command prints is kept. */
const maxOutput = 8000;
const outputPause = 500;

export interface SetupRun {
  ended: Promise<{ exitCode: number | null; output: string; isStopped: boolean; /** Of its programs, after they were told to end. */ left: number; owned: OwnedProcesses | undefined }>;
  stop: () => void;
}

/** Variables of Octave itself. In a command of the person, they would start another Octave or change what Node does. */
const isOwnVariable = (name: string) => /^(OCTAVE_|ELECTRON_|GIT_|VITE_|NODE_OPTIONS$|NODE_ENV$)/.test(name);

/**
 * Stands between Octave and the command. A crash gives Octave no chance to end anything, but it always closes this pipe.
 * Then nothing may go on in the checkout, because nobody would see it.
 */
const guard = `"$1" -l -c "$2" 3<&- & command=$!
{ cat <&3; kill -KILL -$$; } >/dev/null 2>&1 &
exec 3<&-
wait "$command"`;

/**
 * Runs the command of the person in the new checkout, as their own shell would. Everything that it started has ended when this
 * resolves, because the agent must be the only one that writes there.
 */
export function runSetup(command: string, folder: string, onOutput: (output: string) => void): SetupRun {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !isOwnVariable(name)));
  // A login shell, because an app that was not started from a terminal does not have the person's PATH.
  const child = spawn("/bin/sh", ["-c", guard, "octave-setup", process.env["SHELL"] || "/bin/sh", command], { cwd: folder, env: { ...env, CI: env["CI"] ?? "1" }, stdio: ["ignore", "pipe", "pipe", "pipe"], detached: true });
  child.stdio[3]?.on("error", () => {});
  const owned = child.pid === undefined ? undefined : new OwnedProcesses(child.pid, 1000);
  const killGroup = () => {
    if (child.pid === undefined) return;
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // The group is empty.
    }
  };
  // Octave can end without a chance to wait.
  process.once("exit", killGroup);

  let output = "";
  let isStopped = false;
  let timer: NodeJS.Timeout | undefined;
  const read = (part: string) => {
    output = (output + readable(part)).slice(-maxOutput);
    timer ??= setTimeout(() => {
      timer = undefined;
      onOutput(output);
    }, outputPause);
  };
  for (const stream of [child.stdout!, child.stderr!]) stream.setEncoding("utf8").on("data", read);

  const ended = new Promise<number | null>((resolve) => {
    // Not "close": a server in the background can hold the output open for ever.
    child.once("exit", (code) => resolve(code));
    child.once("error", (error) => {
      read(`${error.message}\n`);
      resolve(null);
    });
  }).then(async (exitCode) => {
    // The last lines can still be on their way.
    await new Promise((resolve) => setTimeout(resolve, 50));
    // Seen before the group ends, while everything still has its parents.
    await owned?.alive();
    killGroup();
    await owned?.end();
    const left = (await owned?.settle(0)) ?? 0;
    owned?.stopLooking();
    clearTimeout(timer);
    process.off("exit", killGroup);
    return { exitCode, output, isStopped, left, owned };
  });
  return {
    ended,
    stop: () => {
      isStopped = true;
      killGroup();
    },
  };
}

/** Without colours and cursor movements. A progress bar keeps its last state. */
function readable(text: string) {
  return text
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-_]/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/[^\n]*\r/g, "")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");
}
