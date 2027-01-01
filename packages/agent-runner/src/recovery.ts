import type { RunPause, RunUsage } from "@octave/contracts";
import type { AgentRun, SteerableMessage } from "@octave/core";
import type { Output } from "./journal.ts";

/** What is known about a worker that ended before its work did. */
export interface Evidence {
  /** Everything this worker sent. */
  outputs: Output[];
  /** Everything that all workers of this connection sent, this one included. */
  all: Output[];
  /** The session that the run began with. */
  session: string | null;
}

export type Verdict =
  | { type: "finished" }
  /** The prompt never left, so it can go out as it is. */
  | { type: "resend" }
  | { type: "continue"; session: string; done: string[]; cutOff: string[] }
  | ({ type: "pause" } & RunPause);

type Of<Type extends SteerableMessage["type"]> = Extract<SteerableMessage, { type: Type }>;
const finals = ["completed", "cancelled", "failed", "paused", "disconnected"];
/** Only these show that the agent has read its prompt. */
const proofs = ["text", "activity", "permission", "blocked", "completed", "steer-read"];
const maxActions = 40;

const messagesOf = (outputs: Output[]) => outputs.flatMap((output) => (output.type === "message" ? [output.message] : []));

/** The last word about each tool, in the order in which they began. */
function actionsOf(messages: SteerableMessage[]) {
  const actions = new Map<string, Of<"activity">>();
  for (const message of messages) if (message.type === "activity") actions.set(message.activityId, message);
  return [...actions.values()];
}

/** Tools that still wait for the person, so they did not run. */
function askingTools(outputs: Output[]) {
  const open = new Map<string, string | undefined>();
  const expired = new Set<string>();
  for (const output of outputs) {
    // An answer that came after the end of its agent reached nobody.
    if (output.type === "answered") expired.has(output.requestId) || open.delete(output.requestId);
    else if (output.type === "message" && output.message.type === "request-expired") expired.add(output.message.requestId);
    else if (output.type === "message" && output.message.type === "permission") open.set(output.message.requestId, output.message.activityId);
  }
  return new Set(open.values());
}

/**
 * The tools that an adapter called failed when the program below it ended. Nothing tells them from tools that failed by
 * themselves just before that, so both count as cut off.
 */
function failedLast(messages: SteerableMessage[]) {
  const from = messages.findLastIndex((message) => message.type === "text" || (message.type === "activity" && message.status !== "failed"));
  return new Set(messages.slice(from + 1).flatMap((message) => (message.type === "activity" ? [message.activityId] : [])));
}

/** An agent with a plan says itself what is left. Its last words have to come after its last action. */
function saidItWasDone(messages: SteerableMessage[]) {
  const plan = messages.findLast((message) => message.type === "native" && message.name === "plan_update") as Of<"native"> | undefined;
  const entries = (plan?.payload as { plan?: { entries?: { status?: unknown }[] } } | undefined)?.plan?.entries;
  if (!entries?.length || entries.some(({ status }) => status !== "completed")) return false;
  const last = messages.findLast(({ type }) => type === "text" || type === "activity");
  return last?.type === "text";
}

/**
 * Decides from what is on disk whether another worker may go on. Neither provider promises to do a thing only once, so every
 * doubt about an action ends in a pause.
 */
export function assess({ outputs, all, session }: Evidence): Verdict {
  const messages = messagesOf(outputs);
  const final = messages.findLastIndex(({ type }) => finals.includes(type));
  // A message that the agent read after its end began another turn.
  const reopened = messages.findLastIndex((message) => message.type === "steer-read" && message.startsRun);
  if (final > reopened) return { type: "finished" };

  const lost = outputs.findLast((output) => output.type === "lost");
  if (lost?.type === "lost" && lost.isUnsent) return { type: "resend" };
  // An agent that says that it lost its connection has the message, and what it said about its tools holds.
  const isAgentGone = lost?.type !== "lost" || lost.how !== "ended";
  if (isAgentGone) {
    if (!messages.some(({ type }) => proofs.includes(type))) return { type: "pause", reason: "delivery-unknown", actions: [] };
  }

  const asking = askingTools(outputs);
  const failed = isAgentGone ? failedLast(messages) : new Set<string>();
  const cutOff = actionsOf(messages).filter(({ activityId, status }) => (status === "running" || failed.has(activityId)) && !asking.has(activityId));
  const doubtful = cutOff.filter(({ effect }) => effect !== "none" && effect !== "local");
  if (doubtful.length) return { type: "pause", reason: "action-unknown", actions: titles(doubtful) };
  if (cutOff.length === 0 && asking.size === 0 && isAgentGone && saidItWasDone(messages)) return { type: "finished" };

  const known = messagesOf(all).findLast((message) => message.type === "session") as Of<"session"> | undefined;
  const provider = known?.providerSessionId ?? session;
  if (provider === null) return { type: "pause", reason: "no-session", actions: [] };
  const done = actionsOf(messagesOf(all)).filter(({ status, effect }) => status === "completed" && effect !== "none");
  return { type: "continue", session: provider, done: titles(done), cutOff: titles(cutOff) };
}

const titles = (actions: Of<"activity">[]) => actions.slice(-maxActions).map(({ title, tool }) => title || tool);

/** Asks for the rest of the work, in the session that began it. Titles are quoted as JSON, so none can pass for an instruction. */
export function continuation(run: AgentRun, { session, done, cutOff }: Extract<Verdict, { type: "continue" }>, round: number): AgentRun {
  const { tool, historyTools, coordinationTool, studioTool, connectionId, runId, discussionId, submissionId, origin, selection, brainstormFolder, researchRoots, homeRootCount, workspace } = run;
  const prompt = [
    "[Octave context] Your last turn ended early because the connection was lost. The person did not write this message.",
    "Continue with what is left of their last request, from where you stopped. Do not start over and do not repeat your text.",
    done.length > 0 && `These actions finished. Do not repeat them: ${JSON.stringify(done)}`,
    cutOff.length > 0 && `These were cut off. Look at what they left before you run one again: ${JSON.stringify(cutOff)}`,
    "Before you change a file, look at whether the change is there already. An approval from before does not count any more, so ask again where you need one.",
    "If nothing is left to do, say so in one short sentence and stop.",
  ];
  return {
    ...(run.octie && { octie:true, ...(run.octieRemoteRoots && { octieRemoteRoots:run.octieRemoteRoots }),
      ...(run.tokenLimit !== undefined && { tokenLimit:run.tokenLimit }) }),
    ...(connectionId !== undefined && { connectionId }), runId, discussionId, origin, selection,
    ...(brainstormFolder !== undefined && { brainstormFolder }), ...(researchRoots && { researchRoots }), ...(homeRootCount !== undefined && { homeRootCount }),
    ...(workspace && { workspace }), ...(tool && { tool }), ...(historyTools && { historyTools }), ...(coordinationTool && { coordinationTool }), ...(studioTool && { studioTool }),
    // The adapters send a message with a known key only once.
    submissionId: `${submissionId}-continued-${round}`,
    session: { id: run.session.id, providerSessionId: session },
    handoff: null,
    prompt: prompt.filter(Boolean).join("\n"),
  };
}

// The journal already includes all earlier rounds. Each fresh connector
// starts at zero and can emit the same cumulative report several times.
export function recoveredUsage(outputs:Output[]) {
  let total = 0, input = 0, output = 0;
  for (const item of outputs) {
    if (item.type !== "message" || item.message.type !== "usage") continue;
    const {totalTokens,inputTokens,outputTokens} = item.message.usage;
    total = Math.max(total,totalTokens ?? (inputTokens??0)+(outputTokens??0));
    input = Math.max(input,inputTokens??0);
    output = Math.max(output,outputTokens??0);
  }
  return (usage:RunUsage):RunUsage => ({
    ...usage,
    totalTokens: usage.totalTokens === null ? null : total + usage.totalTokens,
    inputTokens: usage.inputTokens === null ? null : input + usage.inputTokens,
    outputTokens: usage.outputTokens === null ? null : output + usage.outputTokens,
  });
}

/** Before each new agent, after one that did not confirm its account in time. There is no other try after these. */
export const accountPauses = [0, 5000];

/** How many agents did not confirm their account since the prompt that is due now. */
export function accountRetries(all: Output[]) {
  const since = all.findLastIndex(({ type }) => type === "continues");
  return all.slice(since + 1).filter((output) => output.type === "lost" && output.how === "account").length;
}

const seconds = [0, 5, 15, 60, 300, 900];

/** A connection that keeps breaking gets more and more time, but is never given up. */
export const pauseBefore = (brief: number) => seconds[Math.min(brief, seconds.length - 1)]! * 1000;
/** A worker that lasted this long was no part of a loop. */
export const steadyTime = 10 * 60_000;
/** An agent that ends by itself, with a connection, is broken. */
export const maxExits = 3;
