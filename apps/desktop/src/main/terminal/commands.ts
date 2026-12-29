import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { commandProblem, type CommandDraft, type SavedCommand, type SaveCommandResult } from "@octave/contracts/terminal";

/** Commands by the folder of their repository. */
type Saved = Record<string, SavedCommand[]>;

/**
 * The saved commands, in a file that only the main process reads. Their variables can be secrets, so they stay out of
 * the database, the repositories and the workspace events.
 */
export class SavedCommands {
  readonly #file: string;
  #saved: Saved | undefined;

  constructor(file: string) {
    this.#file = file;
  }

  list(repository: string): readonly SavedCommand[] {
    return this.#read()[repository] ?? [];
  }

  find(repository: string, id: string) {
    return this.list(repository).find((command) => command.id === id);
  }

  save(repository: string, id: string | null, draft: CommandDraft): SaveCommandResult {
    const problem = commandProblem(draft);
    if (problem) return { status: "rejected", message: problem };
    const known = this.list(repository);
    const command: SavedCommand = { ...draft, name: draft.name.trim(), command: draft.command.trim(), id: id ?? randomUUID() };
    if (id !== null && !known.some((one) => one.id === id)) return { status: "rejected", message: "This command was deleted meanwhile. Add it again if you still need it." };
    return this.#write(repository, id === null ? [...known, command] : known.map((one) => (one.id === id ? command : one)), command.id);
  }

  delete(repository: string, id: string) {
    const result = this.#write(repository, this.list(repository).filter((command) => command.id !== id), id);
    if (result.status === "rejected") throw new Error(result.message);
  }

  #write(repository: string, commands: SavedCommand[], id: string): SaveCommandResult {
    const saved = { ...this.#read(), [repository]: commands };
    try {
      mkdirSync(dirname(this.#file), { recursive: true });
      writeFileSync(`${this.#file}.new`, `${JSON.stringify(saved, null, 2)}\n`, { mode: 0o600 });
      renameSync(`${this.#file}.new`, this.#file);
    } catch {
      return { status: "rejected", message: "The command could not be saved on this computer. Check that there is room on the disk." };
    }
    this.#saved = saved;
    return { status: "saved", id };
  }

  #read(): Saved {
    if (this.#saved) return this.#saved;
    if (!existsSync(this.#file)) return (this.#saved = {});
    try {
      const saved: unknown = JSON.parse(readFileSync(this.#file, "utf8"));
      if (typeof saved !== "object" || saved === null || !Object.values(saved).every(Array.isArray)) throw new Error("unexpected content");
      return (this.#saved = saved as Saved);
    } catch {
      // Kept, so nothing that the person wrote is overwritten.
      renameSync(this.#file, `${this.#file}.unreadable-${Date.now()}`);
      return (this.#saved = {});
    }
  }
}
