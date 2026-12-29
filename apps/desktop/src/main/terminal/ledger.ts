import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { endTerminal, listProcesses, stillRunning, type ProcessRow } from "./process-tree.ts";

interface Entry {
  mark: string;
  known: Pick<ProcessRow, "pid" | "started">[];
}

/**
 * What runs in the terminals, on disk. After a crash, the next start ends what is left. A process counts as Octave's
 * own only when it still has the mark, or both the number and the start time that were written down.
 */
export class Ledger {
  readonly #file: string;
  #written = "";

  constructor(file: string) {
    this.#file = file;
  }

  write(sessions: readonly { mark: string; known: readonly ProcessRow[] }[]) {
    const entries: Entry[] = sessions.map(({ mark, known }) => ({ mark, known: known.map(({ pid, started }) => ({ pid, started })) }));
    const text = JSON.stringify(entries);
    if (text === this.#written) return;
    try {
      if (entries.length === 0) rmSync(this.#file, { force: true });
      else {
        writeFileSync(`${this.#file}.new`, text, { mode: 0o600 });
        renameSync(`${this.#file}.new`, this.#file);
      }
      this.#written = text;
    } catch {
      // A full disk costs the cleanup after a crash, and not the terminal.
    }
  }

  /** Before the first terminal starts. Resolves to the names of what could not be ended. */
  async recover(): Promise<string[]> {
    const entries = this.#read();
    if (entries.length === 0) return [];
    const rows = await listProcesses();
    // Another try with the next start.
    if (!rows) return [];
    const known = stillRunning(entries.flatMap((entry) => entry.known) as ProcessRow[], rows);
    const left = await endTerminal({ keeper: undefined, marks: entries.map(({ mark }) => mark), known, since: 0 });
    if (!left) return [];
    // The file has only the new terminals from here on, unless this could not finish.
    if (left.length === 0 && this.#written === "") rmSync(this.#file, { force: true });
    return left.map(({ name }) => name);
  }

  #read(): Entry[] {
    if (!existsSync(this.#file)) return [];
    try {
      const entries = JSON.parse(readFileSync(this.#file, "utf8")) as Entry[];
      return entries.filter(({ mark, known }) => /^[\da-f-]{36}$/.test(mark) && Array.isArray(known));
    } catch {
      return [];
    }
  }
}
