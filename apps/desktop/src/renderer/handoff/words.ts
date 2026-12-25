import type { BriefDraft, BriefReference, BriefSection, DraftFailure, DraftInput, DraftProblem } from "@octave/contracts";
import { failures, problems } from "../agent-choice.tsx";

export const sectionNames: Record<BriefSection, string> = { goal: "Goal", openQuestions: "Open questions", acceptanceChecks: "Acceptance checks", ruledOut: "Ruled out", parked: "Parked for later" };

const count = (amount: number, one: string, many = `${one}s`) => `${amount.toLocaleString("en")} ${amount === 1 ? one : many}`;

export function describeProblem(problem: DraftProblem) {
  switch (problem.reason) {
    case "no-agent":
      return "Choose an agent to draft with.";
    case "drafting-unsupported":
      return "This agent cannot work without tools, so it cannot draft. Choose another one.";
    case "nothing-to-read":
      return "There is nothing to read yet. The agent needs a completed reply, a decision or a note.";
    case "too-long":
      return `Decisions and notes take ${problem.characters.toLocaleString("en")} of ${problem.limit.toLocaleString("en")} characters. Leave some out.`;
    default:
      return problems[problem.reason];
  }
}

const draftFailures: Record<Exclude<DraftFailure, keyof typeof failures>, string> = {
  "unreadable-reply": "The reply was not a brief that Octave can read.",
  "unsupported-claims": "Nothing in the reply had a source in this discussion.",
  "used-tool": "The agent tried to use a tool, so it was stopped.",
  disconnected: "The connection to the agent was lost.",
  "app-stopped": "Octave closed before the reply was complete.",
};

export function describeFailure(failure: DraftFailure) {
  if (failure === "session-lost") return "The agent lost its session.";
  return failure in failures ? failures[failure as keyof typeof failures] : draftFailures[failure as keyof typeof draftFailures];
}

/** What an agent gets, in a few words. */
export function describeInput({ sources }: DraftInput) {
  const amount = (kind: BriefReference["kind"]) => sources.filter((source) => source.kind === kind).length;
  const parts = [
    [amount("message"), "message"],
    [amount("decision"), "decision"],
    [amount("note"), "note"],
  ] as const;
  const named = parts.filter(([number]) => number > 0).map(([number, name]) => count(number, name));
  return named.length > 1 ? `${named.slice(0, -1).join(", ")} and ${named.at(-1)}` : (named[0] ?? "nothing");
}

/** Everything that is missing, and why. */
export function describeOmitted({ sources, omitted }: DraftInput) {
  const cut = sources.filter(({ omittedCharacters }) => omittedCharacters > 0).length;
  return [
    ...(omitted.messages > 0 ? [`${count(omitted.messages, "older message")} left out, because the discussion is too long.`] : []),
    ...(cut > 0 ? [`${count(cut, "message")} cut at the beginning, because the discussion is too long.`] : []),
    ...(omitted.unfinishedMessages > 0 ? [`${count(omitted.unfinishedMessages, "message")} left out, because the reply is not complete.`] : []),
    ...(omitted.withheldMessages > 0 ? [`${count(omitted.withheldMessages, "message")} left out together with a decision that you excluded.`] : []),
  ];
}

export const isShortened = ({ sources, omitted }: DraftInput) => omitted.messages > 0 || sources.some(({ omittedCharacters }) => omittedCharacters > 0);

export function describeSource(kind: BriefReference["kind"], role: "user" | "agent" | null | undefined) {
  if (kind === "message") return role === "user" ? "You wrote" : role === "agent" ? "The agent wrote" : "Message";
  return kind === "decision" ? "Decision" : "Note";
}

export const isRunning = (draft: BriefDraft | undefined) => draft?.status === "running" || draft?.status === "stopping";
