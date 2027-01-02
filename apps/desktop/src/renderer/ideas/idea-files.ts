import { maxAttachmentBytes, type Attachment } from "@octave/contracts";
import { useSyncExternalStore } from "react";

/** What becomes of the files that were given to one idea, or to the draft of a project. */
interface Imports {
  isImporting: boolean;
  /** Names every file that did not make it. */
  problem: string;
}

const none: Imports = { isImporting: false, problem: "" };
/** Outside of any screen, because files take a moment and can outlive the editor that they were given to. */
const states = new Map<string, Imports>();
const running = new Map<string, Promise<void>>();
const latest = new Map<string, symbol>();
const listeners = new Set<() => void>();

function put(place: string, state: Imports) {
  if (state.isImporting || state.problem) states.set(place, state);
  else states.delete(place);
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useImports = (place: string) => useSyncExternalStore(subscribe, () => states.get(place) ?? none);

/** Waits for files that are on their way. Returns what went wrong with them, and nothing when none were. */
export async function filesSettled(place: string): Promise<string> {
  const work = running.get(place);
  if (!work) return "";
  await work;
  return (await filesSettled(place)) || (states.get(place)?.problem ?? "");
}

export const clearImportProblem = (place: string) => {
  const state = states.get(place);
  if (state?.problem) put(place, { ...state, problem: "" });
};

/**
 * Stores files one after the other, and then gives them to `add`. It returns nothing when they are a part of the text, or why
 * not. Files that no text takes are deleted again. One file that fails does not keep the others out.
 */
export function importFiles(place: string, files: File[], add: (added: Attachment[]) => Promise<string | undefined>): Promise<void> {
  const before = running.get(place);
  put(place, { isImporting: true, problem: before ? (states.get(place)?.problem ?? "") : "" });
  const turn = Symbol();
  latest.set(place, turn);
  const work = (async () => {
    await before;
    const problem = await store(files, add);
    const isLast = latest.get(place) === turn;
    if (isLast) {
      running.delete(place);
      latest.delete(place);
    }
    put(place, { isImporting: !isLast, problem: [states.get(place)?.problem, problem].filter(Boolean).join(" ") });
  })();
  running.set(place, work);
  return work;
}

async function store(files: File[], add: (added: Attachment[]) => Promise<string | undefined>) {
  const large = files.filter(({ size }) => size > maxAttachmentBytes).map(({ name }) => name);
  const failed: string[] = [];
  const added: Attachment[] = [];
  for (const file of files) {
    if (file.size > maxAttachmentBytes) continue;
    try {
      // A name from another system can have characters that a path cannot.
      const name = file.name.replace(/[\\/:\x00-\x1f]/g, "-").slice(-255);
      added.push(await window.octave.saveAttachment(name, new Uint8Array(await file.arrayBuffer())));
    } catch {
      failed.push(file.name);
    }
  }
  const problems: string[] = [];
  if (large.length > 0) problems.push(`${listNames(large)} ${large.length === 1 ? "exceeds" : "exceed"} 25 MB. Choose ${large.length === 1 ? "a smaller file" : "smaller files"}.`);
  if (failed.length > 0) problems.push(`${listNames(failed)} could not be attached. Try again.`);
  if (added.length > 0) {
    const refusal = await add(added).catch(() => `${listNames(added.map(({ name }) => name))} could not be attached. Try again.`);
    if (refusal !== undefined) {
      problems.push(refusal);
      // What is left is deleted at the next start.
      await window.octave.ideas.discardFiles(added.map(({ id }) => id)).catch(() => {});
    }
  }
  return problems.join(" ");
}

export const listNames = (names: readonly string[]) => new Intl.ListFormat("en", { type: "conjunction" }).format(names.map((name) => `“${name}”`));
