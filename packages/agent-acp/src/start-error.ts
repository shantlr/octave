import { homedir } from "node:os";
import type { AgentStartError } from "@octave/contracts";
import type { Adapter } from "./adapter.ts";

const hidden = "[hidden]";

/**
 * What these texts can say about a person or give away. The words of an agent can come from anywhere, so this errs on the side of
 * hiding too much. Names of packages, paths and settings stay, because they say what to fix.
 */
const secrets: [RegExp, string][] = [
  // Of colors and links in a terminal, and whatever else has no picture.
  // eslint-disable-next-line no-control-regex
  [/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b\[[0-9;?]*[ -/]*[@-~]/g, ""],
  [/[^\P{Cc}\n\t]|\p{Cf}/gu, ""],
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi, "$1"],
  [/(\bhttps?:\/\/[^\s?#"']+)[?#][^\s"']*/gi, "$1"],
  [/[\w.+%-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/gi, hidden],
  [/((?:token|secret|password|passwd|passphrase|api[_-]?key|authorization|credentials?|cookie)["']?\s*[:=]\s*)(?:(?:bearer|basic)\s+)?(?:"[^"\n]*"|'[^'\n]*'|[^\s,;}]+)/gi, `$1${hidden}`],
  [/(\b(?:organi[sz]ation|org|account|user|user ?name|login|email|plan)(?:[_ -]?(?:name|id|uuid))?["']?\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\n,;}]+)/gi, `$1${hidden}`],
  [/\bbearer\s+[\w.~+/=-]{8,}/gi, hidden],
  [/\b(?:sk|pk|rk|gh[a-z]|github_pat|glpat|xox[a-z]|npm)[-_][\w-]{6,}/g, hidden],
  [/\b(?:org|user|acct|account|proj)[-_][A-Za-z0-9]{8,}\b/g, hidden],
  [/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi, hidden],
  [/\beyJ[\w-]+(?:\.[\w-]+)+/g, hidden],
  // Long and random. A name of a package has hyphens, but no capital letters.
  [/(?=[A-Za-z_+=]*\d)(?=[\d_+=]*[A-Za-z])[A-Za-z0-9_+=]{24,}/g, hidden],
  [/(?=[\w.+=-]*\d)(?=[\w.+=-]*[a-z])(?=[\w.+=-]*[A-Z])[\w+=-]{32,}(?:\.[\w+=-]+)*/g, hidden],
];

const maxLength = 600;
const maxLines = 8;

/** `from` is the end that matters: an explanation begins with what happened, and the output of a program ends with it. */
export function readable(text: string, from: "start" | "end" = "start", home = homedir()) {
  let clean = text;
  for (const [pattern, instead] of secrets) clean = clean.replace(pattern, instead);
  if (home.length > 1) clean = clean.replaceAll(home, "~");
  clean = clean.replace(/\/(?:home|Users)\/[^/\s:"']+/g, "~");
  const lines = clean.split("\n").map((line) => line.trimEnd()).filter((line) => line.trim() && !/^\s+at .+/.test(line));
  // Only after everything was hidden, because half of a key looks like no key.
  const kept = (from === "start" ? lines.slice(0, maxLines) : lines.slice(-maxLines)).join("\n").trim();
  const isShort = kept.length <= maxLength && lines.length <= maxLines;
  if (from === "start") return isShort ? kept : `${kept.slice(0, maxLength).trimEnd()}…`;
  return isShort ? kept : `…${kept.slice(-maxLength).trimStart()}`;
}

/** What an agent answered to a request, without the words that say nothing. */
function wordsOf(error: unknown) {
  const { message, data } = (error ?? {}) as { message?: unknown; data?: unknown };
  const { details, message: inner } = (typeof data === "object" && data ? data : { details: data }) as { details?: unknown; message?: unknown };
  return [message, details, inner]
    .flatMap((words) => (typeof words === "string" ? [words.replace(/^internal error(?::\s*|\.?\s*$)/i, "").trim()] : []))
    .find((words) => words !== "");
}

/** Its own reason, or else the last it wrote as an error. */
export async function explainStart(adapter: Pick<Adapter, "errorOutput">, error: unknown): Promise<AgentStartError> {
  const reason = readable(wordsOf(error) ?? "");
  if (reason) return { reason };
  const output = readable((await adapter.errorOutput?.()) ?? "", "end");
  return output ? { reason: output, isOutput: true } : { reason: null };
}
