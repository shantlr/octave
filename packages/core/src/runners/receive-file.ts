import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import type { RunnerFileProblem } from "@octave/contracts";

/** A connection that is gone ends by itself. This is for a runner that is there and sends nothing. In milliseconds. */
const silence = 60_000;
const newLine = 10;

/** This Mac could not keep the file, for example on a full disk. Every other failure is one of the way from the runner. */
export class UnwritableFile extends Error {}

const unwritable = (error: unknown): never => {
  throw new UnwritableFile("The file could not be written", { cause: error });
};

type Answer = { size: number } | { problem: RunnerFileProblem } | { runnerSetupError: string };

/**
 * Takes the file that `send_file` of the worker sends, in the order of its description there. Nothing counts before the last line,
 * because a connection can end at any byte. Whoever asked deletes `to` after a failure.
 */
export async function receiveFile(child: ChildProcess, input: string, to: string, signal: AbortSignal): Promise<Answer> {
  const stop = () => void child.kill();
  const timer = setTimeout(stop, silence);
  signal.addEventListener("abort", stop, { once: true });
  child.on("error", () => {});
  child.stderr!.resume();
  child.stdin!.on("error", () => {}).end(input);
  const output = await open(to, "wx", 0o600).catch((error: unknown) => {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
    stop();
    return unwritable(error);
  });
  try {
    signal.throwIfAborted();
    const hash = createHash("sha256");
    let first = Buffer.alloc(0);
    let last = "";
    let size: number | undefined;
    let left = 0;
    for await (let chunk of child.stdout! as AsyncIterable<Buffer>) {
      timer.refresh();
      if (size === undefined) {
        first = Buffer.concat([first, chunk]);
        const end = first.indexOf(newLine);
        if (end < 0) continue;
        const answer = JSON.parse(first.subarray(0, end).toString()) as Answer;
        if (!("size" in answer)) return answer;
        size = left = answer.size;
        chunk = first.subarray(end + 1);
      }
      const body = chunk.subarray(0, left);
      if (body.length > 0) {
        hash.update(body);
        await output.writeFile(body).catch(unwritable);
        left -= body.length;
      }
      last += chunk.subarray(body.length).toString();
    }
    signal.throwIfAborted();
    if (size === undefined || left > 0 || !last.endsWith("\n")) throw new Error("The connection ended before the file was complete");
    const end = JSON.parse(last) as { digest: string } | { problem: RunnerFileProblem };
    if ("problem" in end) return end;
    if (end.digest !== hash.digest("hex")) throw new Error("The file arrived damaged");
    return { size };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
    stop();
    await output.close();
  }
}
