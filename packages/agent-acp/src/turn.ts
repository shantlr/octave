import { BackgroundWork, StateUpdate, type IdleStateUpdate } from "@agentclientprotocol/sdk/experimental/v2/unstable";

/** Codex can start again when it gets an answer after it said it was finished. This is how long that may take. */
const restartTime = 2000;

/** Finds out when an agent is really finished. An idle state alone is not enough. */
export class Turn {
  readonly #end = Promise.withResolvers<IdleStateUpdate>();
  readonly ended = this.#end.promise;
  #started = false;
  #idle: IdleStateUpdate | undefined;
  #openRequests = 0;
  #answeredWhileIdle = false;
  #timer: NodeJS.Timeout | undefined;

  /** How the agent finished, as soon as nothing speaks against it. `ended` follows a moment later. */
  get finished() {
    return this.#answeredWhileIdle ? undefined : this.#finalIdle;
  }

  /** An agent that is idle with an open question or a subagent goes on by itself. */
  get #finalIdle() {
    if (!this.#started || this.#openRequests > 0 || this.#idle?.background?.some((work) => BackgroundWork.isSubagent(work))) return undefined;
    return this.#idle;
  }

  update(update: StateUpdate) {
    if (StateUpdate.isIdle(update)) this.#idle = update;
    else {
      this.#started = true;
      this.#idle = undefined;
      this.#answeredWhileIdle = false;
    }
    this.#check();
  }

  requestOpened() {
    this.#openRequests += 1;
    this.#check();
  }

  requestClosed() {
    this.#openRequests -= 1;
    this.#answeredWhileIdle = this.#idle !== undefined;
    this.#check();
  }

  dispose() {
    clearTimeout(this.#timer);
  }

  #check() {
    clearTimeout(this.#timer);
    const idle = this.#finalIdle;
    if (!idle) return;
    this.#timer = setTimeout(() => this.#end.resolve(idle), this.#answeredWhileIdle ? restartTime : 0);
  }
}
