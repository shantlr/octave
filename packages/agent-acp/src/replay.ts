import { isDeepStrictEqual } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import { ndJsonStream } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { Adapter } from "./adapter.ts";
import type { Recording } from "./recording.ts";

export interface ReplayOptions {
  /** 1 keeps the recorded pace, 0 has no pauses. */
  pace?: number;
  /** Sends the bytes in pieces of this size, to test how messages are put together again. */
  pieceSize?: number;
  /** Ends the connection after this many messages of the agent. */
  stopAfter?: number;
  /** Sends every update twice, except for pieces of text. Those have no number, so nobody could tell them apart. */
  repeatUpdates?: boolean;
  /** Plays on with another model or thinking level than the recorded one, for a demonstration. */
  acceptAnyChoice?: boolean;
  /** Hears why a replay ended early. */
  onMismatch?: (reason: string) => void;
}

type Choice = { configId: string; value: unknown };
type Message = { id?: unknown; method?: string; params?: Record<string, unknown>; result?: unknown };

/**
 * Stands in for an adapter and plays a recording. There is no process, tool, network or credential here,
 * so an unexpected message can only end the replay. The bytes go through the same parser as those of a real adapter.
 */
export function replay({ manifest, frames }: Recording, cwd: string, options: ReplayOptions = {}): Adapter {
  const { pace = 0, pieceSize, stopAfter = Infinity, repeatUpdates = false, acceptAnyChoice = false, onMismatch } = options;
  const exited = Promise.withResolvers<"exited">();
  const toOctave = new TransformStream<Uint8Array, Uint8Array>(undefined, undefined, { highWaterMark: 1024 });
  const fromOctave = new TransformStream<Uint8Array, Uint8Array>();
  const writer = toOctave.writable.getWriter();
  const received: Message[] = [];
  let wake = Promise.withResolvers<void>();
  let isOver = false;

  const end = (reason?: string) => {
    if (isOver) return;
    isOver = true;
    if (reason !== undefined) onMismatch?.(reason);
    writer.close().catch(() => {});
    wake.resolve();
    exited.resolve("exited");
  };

  const listen = async () => {
    let text = "";
    const decoder = new TextDecoder();
    for await (const bytes of fromOctave.readable) {
      text += decoder.decode(bytes, { stream: true });
      const lines = text.split("\n");
      text = lines.pop()!;
      received.push(...lines.filter((line) => line !== "").map((line) => JSON.parse(line) as Message));
      wake.resolve();
    }
    end();
  };

  const send = async (message: unknown) => {
    const bytes = new TextEncoder().encode(`${JSON.stringify(message).replaceAll('"/project', `"${cwd}`)}\n`);
    for (let start = 0; start < bytes.length; start += pieceSize ?? bytes.length) await writer.write(bytes.slice(start, start + (pieceSize ?? bytes.length)));
  };

  /** A person can stop at any moment, not only where the recording does. */
  const stopIfAsked = async () => {
    if (!received.some(({ method }) => method === "session/cancel")) return false;
    await send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "session-1", update: { sessionUpdate: "state_update", state: "idle", stopReason: "cancelled" } } });
    return true;
  };

  /** Octave asks some things at the same moment, so the order between different methods is not compared. */
  const expect = async (expected: Message) => {
    while (!isOver) {
      const index = received.findIndex((message) => (expected.method === undefined ? message.method === undefined && message.id === expected.id : message.method === expected.method));
      if (index >= 0) return received.splice(index, 1)[0]!;
      if (await stopIfAsked()) return undefined;
      wake = Promise.withResolvers();
      await wake.promise;
    }
    return undefined;
  };

  const nextFromOctave = (index: number) => (frames.slice(index).find(({ from, message }) => from === "octave" && "method" in message)?.message as Message | undefined)?.method;

  const play = async () => {
    const actualIds = new Map<unknown, unknown>();
    let chosen: Choice[] = [];
    let sent = 0;
    let previous = 0;
    for (const [index, { at, from, message }] of frames.entries()) {
      if (isOver) return;
      const recorded = { ...(message as Message) };
      if (from === "octave") {
        const actual = await expect(recorded);
        if (!actual) return;
        if (acceptAnyChoice && Array.isArray(actual.params?.["configOptions"])) {
          chosen = actual.params["configOptions"] as Choice[];
          recorded.params = { ...recorded.params, configOptions: chosen };
        }
        const difference = compare(recorded, actual);
        if (difference) return end(difference);
        if (recorded.method !== undefined) actualIds.set(recorded.id, actual.id);
      } else {
        if (pace > 0) await wait(Math.max(0, at - previous) * pace);
        if (isOver || (nextFromOctave(index) !== "session/cancel" && (await stopIfAsked()))) return;
        await send(recorded.method === undefined ? { ...withChoice(recorded, chosen), id: actualIds.get(recorded.id) } : recorded);
        if (repeatUpdates && recorded.method === "session/update" && !JSON.stringify(recorded).includes("_chunk")) await send(recorded);
        if (++sent >= stopAfter) return end();
      }
      previous = at;
    }
    if (!manifest.isComplete) return end();
    // A real adapter stays until its input ends. What Octave sends now has no recorded answer.
    while (!isOver) {
      if (received.some(({ method }) => method !== undefined && method !== "session/cancel")) return end("Octave sent more than the recording has");
      wake = Promise.withResolvers();
      await wake.promise;
    }
  };

  listen().catch(() => end());
  play().catch(() => end());
  return {
    stream: ndJsonStream(fromOctave.writable, toOctave.readable),
    pid: undefined,
    exited: exited.promise,
    stop: async () => end(),
  };
}

function withChoice(message: Message, chosen: Choice[]): Message {
  const result = message.result as { configOptions?: { configId: string; currentValue?: unknown }[] } | undefined;
  if (!result?.configOptions || chosen.length === 0) return message;
  const configOptions = result.configOptions.map((option) => ({ ...option, currentValue: chosen.find(({ configId }) => configId === option.configId)?.value ?? option.currentValue }));
  return { ...message, result: { ...result, configOptions } };
}

/** The text of a message may differ, because a person can type anything in front of a recording. */
function compare(recorded: Message, actual: Message) {
  if (recorded.method === undefined) return isDeepStrictEqual(recorded.result, actual.result) ? undefined : "Octave answered differently than in the recording";
  for (const field of ["sessionId", "configOptions", "protocolVersion"]) {
    if (!isDeepStrictEqual(recorded.params?.[field], actual.params?.[field])) return `Octave sent another ${field} with ${recorded.method}`;
  }
  return undefined;
}
