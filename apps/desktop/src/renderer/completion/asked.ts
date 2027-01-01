import { create } from "zustand";

/** "sending" until Octave has answered. After that, the time when the request was accepted. */
interface Asked {
  what: "resolve" | "commit";
  acceptedAt: number | undefined;
}

export type AskState = "sending" | "sent";

/** By discussion, so an answer that is still on its way is known when the person comes back to it. */
const asked = create<Record<string, Asked | undefined>>(() => ({}));

export async function askAgent<Answer extends { status: string } | undefined>(discussionId: string, what: Asked["what"], ask: () => Promise<Answer>) {
  asked.setState({ [discussionId]: { what, acceptedAt: undefined } });
  const answer = await ask().catch(() => undefined);
  asked.setState({ [discussionId]: answer?.status === "accepted" ? { what, acceptedAt: performance.now() } : undefined });
  return answer;
}

/** What the button says about the request. `lookedAt` is when the check of the checkout began that is on screen. Only a later one than the acceptance knows what the agent does. */
export function useAsked(discussionId: string, what: Asked["what"], lookedAt: number): AskState | undefined {
  const last = asked((state) => state[discussionId]);
  if (last?.what !== what) return undefined;
  if (last.acceptedAt === undefined) return "sending";
  return lookedAt > last.acceptedAt ? undefined : "sent";
}
