import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** From one moment to another, in milliseconds as `Date.now()` has them. */
export interface Span {
  from: number;
  to: number;
}

/** What a program of macOS prints. Undefined when there is none or it may not run, as on Linux or in a sandbox. */
export type Ask = (program: string, args: string[]) => string | undefined;

/** Tests put a folder here with programs that play macOS. */
export const playedVariable = "OCTAVE_PLAYED_SLEEP";
/** A file for notices, so that the program above can repeat them at its own end. */
export const notesVariable = "OCTAVE_SLEEP_NOTES";

const askSystem: Ask = (program, args) => {
  const played = process.env[playedVariable];
  // The log has everything of a week, which can be 40 MB and take some seconds.
  const { status, stdout } = spawnSync(played ? join(played, program.split("/").at(-1)!) : program, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1024 ** 3, timeout: 60_000 });
  return status === 0 ? stdout : undefined;
};

const middle = ({ from, to }: Span) => (from + to) / 2;

/** Every sleep in the power log. A short wake in the dark ends one, although the screen stays off. */
function readLog(log: string, lastWake: number) {
  const spans: Span[] = [];
  let from: number | undefined;
  for (const [, day, time, zone, kind, text] of log.matchAll(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ([+-]\d{4}) (Sleep|Wake|DarkWake) *\t(.*)$/gm)) {
    const at = Date.parse(`${day}T${time}${zone!.slice(0, 3)}:${zone!.slice(3)}`);
    if (kind !== "Sleep") {
      if (from !== undefined) spans.push({ from, to: at });
      from = undefined;
    } else if (text!.startsWith("Entering Sleep")) from ??= at;
  }
  // The log can be a moment behind.
  if (from !== undefined && lastWake > from) spans.push({ from, to: lastWake });
  return spans;
}

/**
 * When the Mac slept since `start`, except while the run only waited for its turn. It asks macOS, which knows this exactly,
 * because a gap in the time of a program can also come from load. Empty when macOS does not say.
 */
export function sleepsSince(start: number, waits: readonly Span[] = [], ask: Ask = askSystem): Span[] {
  const last = ask("/usr/sbin/sysctl", ["kern.sleeptime", "kern.waketime"]);
  const [from, to] = ["sleeptime", "waketime"].map((name) => {
    const found = last?.match(new RegExp(`^kern\\.${name}: \\{ sec = (\\d+), usec = (\\d+) \\}`, "m"));
    return found ? Number(found[1]) * 1000 + Number(found[2]) / 1000 : 0;
  }) as [number, number];
  if (to <= start || from <= 0 || to <= from) return [];
  const spans = readLog(ask("/usr/bin/pmset", ["-g", "log"]) ?? "", to);
  // The kernel is the more reliable one, but it only knows the last sleep.
  if (!spans.some((span) => span.from < to && span.to > from)) spans.push({ from, to });
  // Nothing starts or ends while the Mac sleeps, so each sleep is completely inside or outside. The log is only exact to a few seconds.
  return spans.filter((span) => middle(span) > start && !waits.some((wait) => middle(span) >= wait.from && middle(span) <= wait.to));
}

function duration(ms: number) {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  const minutes = Math.round(seconds / 60);
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function describeSleep(spans: readonly Span[]) {
  if (spans.length === 0) return undefined;
  // This locale writes 2026-12-31 14:56:46, in the time of this Mac.
  const [first, last] = [spans[0]!.from, spans.at(-1)!.to].map((at) => new Date(at).toLocaleString("sv-SE")) as [string, string];
  const end = first.slice(0, 10) === last.slice(0, 10) ? last.slice(11) : last;
  const total = duration(spans.reduce((sum, { from, to }) => sum + to - from, 0));
  return `The Mac slept during this run, from ${first} to ${end}, ${spans.length === 1 ? `for ${total}` : `${spans.length} times and for ${total} in total`}. Failures don't count, so if anything failed, the run has to be repeated. Tests that passed still count, but the times are not valid.`;
}

export function tellSleep(notice: string) {
  console.error(`[sleep] ${notice}`);
  const file = process.env[notesVariable];
  if (file) appendFileSync(file, `${notice}\n`);
}

/** The last thing that a run does. It changes no result. */
export function reportSleep(start: number, waits?: readonly Span[]) {
  const notice = describeSleep(sleepsSince(start, waits));
  if (notice) tellSleep(notice);
}

/** Gathers what the programs with this environment say about sleep. */
export function collectSleep() {
  // It only appears when somebody has something to say.
  const file = join(tmpdir(), `octave-sleep-${randomUUID()}`);
  return {
    env: { ...process.env, [notesVariable]: file },
    /** Ends the collection. */
    take(): string[] {
      try {
        return readFileSync(file, "utf8").trim().split("\n");
      } catch {
        // Nobody had anything to say.
        return [];
      } finally {
        rmSync(file, { force: true });
      }
    },
  };
}
