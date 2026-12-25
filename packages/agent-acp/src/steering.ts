import { ContentBlock, methods, type ClientContext, type ContentChunk, type UserMessage } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { Provider } from "./providers.ts";

/** What the adapter's answer says about a message. `accepted` is no receipt: Codex can still drop it without a word. */
type Answer = "read" | "accepted" | "returned" | "uncertain";
type Verdict = Exclude<Answer, "accepted">;
/** `isRepeated` when the same message was given again, and nothing new happened. */
type VerdictListener = (submissionId: string, verdict: Verdict, isRepeated: boolean) => void;

interface Message {
  submissionId: string;
  text: string;
  state: "held" | "sent" | "accepted" | Verdict;
}

const steeringMethod = "_session/steering";
/** The adapter gives this answer only when the agent never read the message. */
const refusedByStop = -32800;

/** Whether this adapter can take a message without ever starting a turn for it. From the answer to `initialize`. */
export function announcesSteering(meta: Record<string, unknown> | null | undefined) {
  return (meta?.["steering"] as { supported?: unknown } | undefined)?.supported === true;
}

/**
 * Messages that a person writes while the agent works. Each one gets exactly one verdict, and is sent at most once.
 * When something may be sent is up to the session.
 */
export class Steering {
  readonly #kind: Provider["steering"];
  readonly #onVerdict: VerdictListener;
  readonly #messages = new Map<string, Message>();
  /** Codex can repeat a message in several updates. */
  readonly #repeatedIds = new Set<string>();
  /** Codex connects a message only by its text. After an unclear answer, the next one has to wait for the end of the turn. */
  #isUnclear = false;
  #turn = 0;
  /** Set once the adapter says that it has the extension. */
  isAnnounced = false;

  constructor(kind: Provider["steering"], onVerdict: VerdictListener) {
    this.#kind = kind;
    this.#onVerdict = onVerdict;
  }

  /** Messages without a verdict, in the order in which they were written. */
  get pending() {
    return this.#unsettled().map(({ submissionId }) => submissionId);
  }

  /** Repeats the verdict of a message that has one. A known message is never sent again. */
  add(submissionId: string, text: string) {
    const known = this.#messages.get(submissionId);
    if (!known) this.#messages.set(submissionId, { submissionId, text, state: "held" });
    else if (isVerdict(known.state)) this.#onVerdict(submissionId, known.state, true);
  }

  /** Sends what waits. The session makes sure that the agent works and nobody stopped it. */
  send(agent: ClientContext, sessionId: string) {
    if (this.#kind === "extension" && !this.isAnnounced) return this.returnHeld();
    for (const message of this.#unsettled()) {
      if (message.state !== "held") continue;
      if (this.#kind === "extension" && (this.#isUnclear || this.#unsettled().some(({ state }) => state !== "held"))) return;
      message.state = "sent";
      const turn = this.#turn;
      void this.#request(agent, sessionId, message).then((answer) => {
        // It was accepted for a turn that ended meanwhile, and the agent never repeated it.
        if (answer === "accepted" && turn !== this.#turn) this.#settle(message, "returned");
        else if (answer !== "accepted") this.#settle(message, answer);
        else if (message.state === "sent") message.state = "accepted";
      });
    }
  }

  /** The agent wrote a message of the person into its conversation. For Codex, this is the only receipt. */
  repeated(update: UserMessage | ContentChunk) {
    if (this.#kind !== "extension" || this.#repeatedIds.has(update.messageId)) return;
    this.#repeatedIds.add(update.messageId);
    const text = [update.content ?? []].flat().map((block) => (ContentBlock.isText(block) ? block.text : "")).join("");
    const message = this.#unsettled().find(({ state }) => state !== "held");
    if (message?.text === text) this.#settle(message, "read");
  }

  /** Nothing that was not sent yet may still reach the agent. */
  returnHeld() {
    for (const message of this.#unsettled()) if (message.state === "held") this.#settle(message, "returned");
  }

  turnEnded() {
    this.#turn += 1;
    this.#isUnclear = false;
    this.returnHeld();
    // Codex dropped it, for example after a denial or a stop.
    for (const message of this.#unsettled()) if (message.state === "accepted") this.#settle(message, "returned");
  }

  /** Nobody can answer any more. */
  lost() {
    this.returnHeld();
    for (const message of this.#unsettled()) this.#settle(message, "uncertain");
  }

  #unsettled() {
    return [...this.#messages.values()].filter(({ state }) => !isVerdict(state));
  }

  #settle(message: Message, verdict: Verdict) {
    if (isVerdict(message.state)) return;
    message.state = verdict;
    message.text = "";
    if (verdict === "uncertain") this.#isUnclear = true;
    this.#onVerdict(message.submissionId, verdict, false);
  }

  async #request(agent: ClientContext, sessionId: string, { submissionId, text }: Message): Promise<Answer> {
    const prompt = [{ type: "text" as const, text }];
    try {
      if (this.#kind === "prompt") {
        await agent.request(methods.agent.session.prompt, { sessionId, prompt, idempotencyKey: submissionId });
        return "read";
      }
      // Without `promptRequired`, Codex would start a turn by itself for a message that comes too late.
      const { outcome } = await agent.request<{ outcome?: unknown }, unknown>(steeringMethod, { sessionId, prompt, _meta: { steering: { idleBehavior: "promptRequired" } } });
      return outcome === "injected" ? "accepted" : outcome === "promptRequired" ? "returned" : "uncertain";
    } catch (error) {
      return (error as { code?: unknown }).code === refusedByStop ? "returned" : "uncertain";
    }
  }
}

function isVerdict(state: Message["state"]): state is Verdict {
  return state === "read" || state === "returned" || state === "uncertain";
}

