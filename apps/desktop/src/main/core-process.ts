import { join } from "node:path";
import { utilityProcess } from "electron";
import type { WorkspaceEvent } from "@octave/contracts";
import type { StartupStage } from "@octave/core/startup";
import type { AgentControl, AgentStats, CoreAnswers, CoreQuestion, CoreSettings, FromCore, StudioResponse, ToCore } from "../core/protocol.ts";

const stopTimeout = 3000;
const killTimeout = 1000;

/** Starts the core in its own process and matches its answers to the questions asked. */
export class CoreProcess {
  readonly #child: Electron.UtilityProcess;
  readonly #waiting = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void }>();
  readonly #exited: Promise<void>;
  readonly ready: Promise<void>;
  #nextId = 0;
  #isRunning = true;

  constructor(settings: CoreSettings, options: { onProgress: (stage: StartupStage, step: number) => void; onEvent: (event: WorkspaceEvent) => void; onExit: () => void }) {
    this.#child = utilityProcess.fork(join(import.meta.dirname, "core.js"), [], {
      serviceName: "Octave Core",
      // With the environment of Octave as it is. The agents inherit it, so their commands share the temporary folder of the system. That of the profile is for Electron.
      // node:sqlite still announces itself as experimental on each start.
      execArgv: ["--disable-warning=ExperimentalWarning"],
    });
    this.#exited = new Promise((resolve) => {
      this.#child.once("exit", () => {
        this.#isRunning = false;
        for (const { reject } of this.#waiting.values()) reject(new Error("The core stopped"));
        this.#waiting.clear();
        resolve();
        options.onExit();
      });
    });
    this.ready = new Promise((resolve, reject) => {
      this.#child.on("message", (message: FromCore) => {
        if (message.type === "progress") options.onProgress(message.stage, message.step);
        else if (message.type === "ready") resolve();
        else if (message.type === "failed") reject(new Error(message.code));
        else if (message.type === "event") options.onEvent(message.event);
        else this.#settle(message);
      });
      void this.#exited.then(() => reject(new Error("unexpected")));
    });
    this.#send({ type: "start", settings });
  }

  handle<Type extends CoreQuestion["type"]>(command: Extract<CoreQuestion, { type: Type }>): Promise<CoreAnswers[Type]> {
    return this.#ask((id) => ({ type: "command", id, command }));
  }

  studioPreview(revisionId: string, digest: string, path: string): Promise<StudioResponse> {
    return this.#ask(id => ({ type: "studio", id, revisionId, digest, path }));
  }

  controlAgent(control: AgentControl): Promise<AgentStats> {
    return this.#ask((id) => ({ type: "agent-control", id, control }));
  }

  /** Lets the core begin what nobody waits for. */
  startBackground() {
    if (this.#isRunning) this.#send({ type: "background" });
  }

  /** At once, for a core that never got ready and so has nothing to save. */
  async kill() {
    if (!this.#isRunning) return;
    const { pid } = this.#child;
    this.#child.kill();
    // One that hangs in the system can miss the first request, and the launch has to end all the same.
    const timer = setTimeout(() => {
      try {
        if (pid !== undefined && this.#isRunning) process.kill(pid, "SIGKILL");
      } catch {
        // It ended at this moment.
      }
    }, killTimeout);
    await Promise.race([this.#exited, new Promise((resolve) => setTimeout(resolve, 2 * killTimeout))]);
    clearTimeout(timer);
  }

  /** Resolves when the process is gone. */
  async stop() {
    if (!this.#isRunning) return;
    this.#send({ type: "stop" });
    const timer = setTimeout(() => this.#child.kill(), stopTimeout);
    await this.#exited;
    clearTimeout(timer);
  }

  #ask<Result>(message: (id: number) => ToCore): Promise<Result> {
    if (!this.#isRunning) return Promise.reject(new Error("The core stopped"));
    const id = ++this.#nextId;
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, { resolve, reject });
      this.#send(message(id));
    });
  }

  #settle(message: Extract<FromCore, { type: "result" | "error" }>) {
    const waiting = this.#waiting.get(message.id);
    this.#waiting.delete(message.id);
    if (message.type === "result") waiting?.resolve(message.result as never);
    else waiting?.reject(new Error(message.message));
  }

  #send(message: ToCore) {
    this.#child.postMessage(message);
  }
}
