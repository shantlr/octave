import { dialog, type BrowserWindow, type MessageBoxOptions } from "electron";
import type { CommandResults, CompletionCommand, Implementation, WorkspaceEvent } from "@octave/contracts";
import type { RunningProgram, Terminals } from "./terminal/index.ts";

type CleanupCommand = Extract<CompletionCommand, { type: "completion.clean-up" | "completion.merge" }>;
type CleanupAnswer = CommandResults[CleanupCommand["type"]];

/** More would not help to decide. */
const maxNamed = 6;

/** One line for each program, for a question of the system. */
export function describePrograms(programs: readonly RunningProgram[]) {
  const lines = programs.slice(0, maxNamed).map(({ name, port, title }) => `• ${name}${port === null ? "" : ` :${port}`} in “${title}”`);
  return [...lines, ...(programs.length > maxNamed ? [`• ${programs.length - maxNamed} more`] : [])].join("\n");
}

export const countPrograms = (count: number) => (count === 1 ? "1 program still runs in a terminal" : `${count} programs still run in terminals`);

export async function reportLeft(names: string[], window?: BrowserWindow) {
  const options: MessageBoxOptions = {
    type: "warning",
    message: `Octave could not end ${names.join(", ")}`,
    detail: "It still runs, and can keep its port. A program that was started with sudo needs your password to end. End it in another terminal or in Activity Monitor.",
    buttons: ["OK"],
  };
  await (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
}

/** Whether the checkout is still about to go away. */
const isCleaning = ({ completion }: Implementation) => completion !== null && !completion.issue && !completion.cleanup.issue && (completion.status === "merging" || (completion.status === "merged" && completion.cleanup.state === "pending"));

/**
 * Before the checkout of an implementation goes away, its terminal ends, because nobody can work in a folder that is
 * gone. It stays closed until the cleanup is over.
 */
export class CheckoutGuard {
  readonly #terminals: Terminals;
  readonly #canAsk: boolean;
  readonly #releases = new Map<string, () => void>();

  constructor(terminals: Terminals, canAsk: boolean) {
    this.#terminals = terminals;
    this.#canAsk = canAsk;
  }

  async handle(command: CleanupCommand, window: BrowserWindow | undefined, next: () => Promise<CleanupAnswer>): Promise<CleanupAnswer> {
    if (command.type === "completion.merge" && !command.removesCheckout) return next();
    const { discussionId } = command;
    const isMerge = command.type === "completion.merge";
    // Who merges is done with the checkout, so a merge ends its programs without a question.
    const programs = isMerge || !this.#canAsk ? [] : await this.#terminals.running(discussionId);
    if (programs.length > 0 && !(await this.#ask(programs, window))) return { status: "rejected", reason: "terminal-in-use", message: "Nothing was changed, because a program still runs in the terminal." };
    try {
      const release = await this.#terminals.holdClosed(discussionId);
      this.#release(discussionId);
      this.#releases.set(discussionId, release);
    } catch (error) {
      return { status: "rejected", reason: "terminal-in-use", message: `${(error as Error).message}, so ${isMerge ? "nothing was merged" : "the worktree was not removed"}.` };
    }
    try {
      const answer = await next();
      if (answer.status === "rejected") this.#release(discussionId);
      return answer;
    } catch (error) {
      this.#release(discussionId);
      throw error;
    }
  }

  receive(event: WorkspaceEvent) {
    if (event.type === "implementation.changed" && !isCleaning(event.implementation)) this.#release(event.implementation.discussionId);
  }

  async #ask(programs: RunningProgram[], window: BrowserWindow | undefined) {
    const options: MessageBoxOptions = {
      type: "warning",
      message: countPrograms(programs.length),
      detail: `${describePrograms(programs)}\n\nThe worktree is removed, so ${programs.length === 1 ? "it has" : "they have"} to end first.`,
      buttons: ["Cancel", "End and remove"],
      defaultId: 0,
      cancelId: 0,
    };
    const { response } = await (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
    return response === 1;
  }

  #release(discussionId: string) {
    this.#releases.get(discussionId)?.();
    this.#releases.delete(discussionId);
  }
}
