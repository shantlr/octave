import { BackgroundWork, SessionUpdate, StateUpdate } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { BackgroundCheck } from "@octave/contracts";
import { effectOfCommand } from "./effects.ts";
import type { SessionEvent } from "./events.ts";

/** Claude names a terminal after its Bash call. The call completing can mean only that it launched. */
export class BackgroundChecks {
  readonly #terminals = new Map<string, BackgroundCheck>();
  readonly #pending = new Set<string>();
  #awaitingReply = false;
  #requested = false;

  get hasPending() {
    return this.#pending.size > 0;
  }

  get waiting() {
    return this.hasPending || this.#awaitingReply;
  }

  get needsReport() {
    return !this.hasPending && this.#awaitingReply;
  }

  requestReport() {
    if (!this.needsReport || this.#requested) return false;
    this.#requested = true;
    return true;
  }

  replied() {
    this.#awaitingReply = false;
  }

  apply(update: SessionUpdate, emit: (event: SessionEvent) => void) {
    const publish = (check: BackgroundCheck) => {
      const status = !check.ended ? "running" : check.exitCode ? "failed" : "completed";
      emit({ type: "activity", activityId: check.id, tool: "Bash", title: check.command, status, effect: effectOfCommand(check.command), check: { ...check } });
    };
    const terminal = (id: string) => {
      let check = this.#terminals.get(id);
      if (!check) {
        check = { id, command: "", output: "", started: Date.now() };
        this.#terminals.set(id, check);
      }
      return check;
    };
    const finish = (check: BackgroundCheck) => {
      this.#terminals.delete(check.id);
      if (!this.#pending.delete(check.id)) return check;
      check.ended = Date.now();
      this.#awaitingReply = true;
      this.#requested = false;
      publish(check);
    };

    if (SessionUpdate.isStateUpdate(update) && (StateUpdate.isIdle(update) || StateUpdate.isRunning(update) || StateUpdate.isRequiresAction(update)) && update.background) {
      const listed = new Set(update.background.filter(BackgroundWork.isTerminal).map(work => work.terminalId));
      for (const id of listed) {
        if (!this.#pending.has(id)) publish(terminal(id));
        this.#pending.add(id);
      }
      for (const id of this.#pending) if (!listed.has(id)) finish(terminal(id));
    } else if (SessionUpdate.isTerminalUpdate(update) || SessionUpdate.isTerminalOutputChunk(update)) {
      const check = terminal(update.terminalId);
      if (SessionUpdate.isTerminalUpdate(update)) {
        check.command = update.command ?? check.command;
        if (update.output) check.output = Buffer.from(update.output.data, "base64").toString().slice(-16384);
        if (update.exitStatus) {
          // Claude Code appends a closing line to the output file but often sends an empty exitStatus.
          // Only consult it on a real terminal exit, never to decide whether work is still pending.
          const footer = /(?:^|\n)\[exited with code (\d{1,3})\]\r?\n$/.exec(check.output);
          if (update.exitStatus.exitCode != null) check.exitCode = update.exitStatus.exitCode;
          else if (footer && !update.exitStatus.signal) check.exitCode = Number(footer[1]);
          return finish(check);
        }
      } else check.output = (check.output + Buffer.from(update.data, "base64").toString()).slice(-16384);
      if (this.#pending.has(check.id)) publish(check);
    }
  }
}
