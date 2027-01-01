import { configurableAgents, offeredAgents, thinkingLevelsFor, type AgentCatalog, type AgentDefault, type ResendSteerResult, type Run, type ResolveSteerResult, type RunFailure, type RunnerSetupIssue, type RunPause, type SelectionProblem, type Steer, type SteerResult, type SubmitResult, type UndeliveredAttachment } from "@octave/contracts";

export const problems: Record<SelectionProblem, string> = {
  "agent-off": "This agent is turned off. Turn it on in Settings → Agents, or choose another one.",
  "unknown-backend": "This agent is no longer offered. Choose another one.",
  "backend-unavailable": "Not available right now. Choose another agent, or open this choice to check again.",
  "unsupported-model": "This model is no longer offered. Choose another one.",
  "unsupported-thinking": "This thinking level is not offered for the model. Choose another one.",
};

/** Set while there is nothing to choose from, with the way out of it. */
export function explainNoAgents(catalog: AgentCatalog) {
  if (offeredAgents(catalog).length > 0) return undefined;
  const agents = configurableAgents(catalog);
  // An empty explanation reserves the status for the picker’s agent check.
  if (agents.some(({ availability, isOff }) => !isOff && (availability.status === "unchecked" || availability.status === "checking"))) return "";
  if (agents.some(({ availability }) => availability.status === "available")) return "No agent is enabled. Turn one on in Settings → Agents.";
  return "No agent is ready to use. Settings → Agents shows what is missing.";
}

/** An agent would answer without knowing what was said before. */
export const unreadableNote = "Octave cannot read the messages here.";

/** Why a message was not sent, and what to do about it. */
export function explainRejection(result: Extract<SubmitResult, { status: "rejected" }>) {
  if (result.reason === "decisions-too-long") return `Decisions take ${result.characters.toLocaleString("en")} of ${result.limit.toLocaleString("en")} characters. Shorten or withdraw some in Handoff.`;
  if (result.reason === "workspace-unavailable") return "The checkout is not ready, so nothing was sent.";
  if (result.reason === "discussion-unreadable") return unreadableNote;
  if (result.reason === "part-settled") return "This part changed in the meantime, so nothing was sent.";
  if (result.reason === "knowledge-changed") return "Project knowledge changed at that moment, so nothing was sent. Send it again.";
  return result.reason in problems ? problems[result.reason as SelectionProblem] : "Your message was not sent.";
}

type SteerRejection = Extract<SteerResult | ResolveSteerResult | ResendSteerResult, { status: "rejected" }>;

const steerProblems: Partial<Record<SteerRejection["reason"], string>> = {
  "run-over": "The reply ended first, so nothing was sent. Send it as the next message.",
  "run-stopping": "The agent is stopping, so nothing was sent.",
  "not-supported": "This agent takes no messages while it works.",
  "draft-too-long": "Your draft would get too long. Shorten it first.",
  "run-active": "The agent is still busy, so nothing was sent.",
};

/** Why a message to a working agent went nowhere. Its text is always kept. */
export function explainSteer(result: SteerRejection) {
  return steerProblems[result.reason] ?? explainRejection(result as Extract<SubmitResult, { status: "rejected" }>);
}

/** What is uncertain, and what the person can do about it. The actions themselves follow below. */
export function explainPause({ reason, actions }: RunPause, name: string) {
  switch (reason) {
    case "delivery-unknown":
      return `Paused. ${name} ended before it showed whether it got your message, so Octave did not send it again. Sending it again can repeat work.`;
    case "action-unknown":
      return `Paused. The work was cut off during ${actions.length === 1 ? "this action" : "these actions"}, and Octave cannot check whether ${actions.length === 1 ? "it" : "they"} took effect. Check that yourself before you go on.`;
    case "not-stopped":
      return `Paused. A program that ${name} started could still be running, so Octave started no other one.`;
    case "no-session":
      return `Paused. ${name} left no session that could go on. Your next message starts a new one with a summary.`;
    case "restart-limit":
      return `Paused. ${name} ended early several times, although it has a connection.`;
  }
}

export const failures: Record<RunFailure, string> = {
  "not-installed": "The agent is not installed on this computer.",
  "start-failed": "The agent did not start.",
  "start-timeout": "The agent did not start in time.",
  "signed-out": "The agent is signed out.",
  "billing-unclear": "Octave could not tell how this would be billed, so nothing was sent.",
  "option-unavailable": "The agent could not use this model, thinking level or permission mode. If Auto is selected, try Ask.",
  "session-lost": "The agent lost its session. The next message starts a new one with a summary of this discussion.",
  "usage-limit": "The agent's usage limit is reached.",
  "token-limit": "The token limit for this reply is reached.",
  "no-progress": "The agent made no progress and was stopped.",
  "stopped-early": "The agent stopped before it finished.",
  "backend-error": "The agent reported an error.",
  "workspace-unavailable": "The checkout could not be used, so nothing was sent.",
  "connection-lost": "The agent lost its connection.",
  "attachment-undelivered": "An attachment could not be delivered, so nothing was sent.",
  "runner-setup": "The runner could not be set up for agents, so nothing was sent.",
  "tools-missing": "A tool that the repository asks for could not be installed on the runner, so nothing was sent.",
};

const setupProblems: Record<RunnerSetupIssue["problem"], string> = {
  "no-download": "The runner could not download what its agents need, so nothing was sent. Check its internet connection and send again.",
  unsupported: "Agents cannot run on the system of this runner, so nothing was sent.",
  full: "The runner has no room for what its agents need, so nothing was sent. Free up space there and send again.",
  "not-writable": "Octave cannot write to its folder on the runner, so nothing was sent. Check its permissions and send again.",
  "not-mounted": "The storage folder of this runner is not available, so nothing was sent. Check that its disk is mounted and send again.",
  incomplete: "Octave could not install the agents completely on the runner, so nothing was sent. Send again to install them once more.",
};

/** The next try goes on with what is there already. */
const explainSetup = ({ problem, detail }: RunnerSetupIssue) => (detail ? `${setupProblems[problem]} (${detail})` : setupProblems[problem]);

function explainUndelivered({ name, reason }: UndeliveredAttachment, outcome = "nothing was sent") {
  switch (reason) {
    case "missing":
      return `“${name}” is no longer on this Mac, so ${outcome}. Attach it again.`;
    case "full":
      return `The runner has no room for “${name}”, so ${outcome}. Free up space there and send again.`;
    case "refused":
      return `The runner could not save “${name}”, so ${outcome}. Check its disk and send again.`;
  }
}

/** Why a message to a working agent stayed here. */
export function explainReturned({ undelivered }: Pick<Steer, "undelivered">, name: string) {
  return undelivered ? explainUndelivered(undelivered, "this message was not delivered") : `Not delivered. ${name} never read this.`;
}

/** `hasWorked` when the agent got the message earlier in the same run, before the connection broke. */
export function explainFailure({ failure, accountProblem, undelivered, runnerSetup }: Pick<Run, "failure" | "accountProblem" | "undelivered" | "runnerSetup">, name: string, hasWorked: boolean) {
  if (undelivered) return explainUndelivered(undelivered);
  if (runnerSetup) return explainSetup(runnerSetup);
  if (accountProblem === "account-no-status") return `${name} did not confirm your account in time. ${hasWorked ? "The work stopped there." : "Nothing was sent."}`;
  return failures[failure ?? "backend-error"];
}

const nameOf = (options: { id: string; name: string }[], id: string) => options.find((option) => option.id === id)?.name ?? id;

export function describeAgent({ backends }: AgentCatalog, selection: AgentDefault) {
  if (!selection) return "Ask each time";
  const backend = backends.find(({ id }) => id === selection.backendId);
  if (!backend) return selection.backendId;
  const { modelId, thinkingId } = selection;
  return [backend.name, ...(modelId === null ? [] : [nameOf(backend.models, modelId)]), ...(thinkingId === null ? [] : [nameOf(thinkingLevelsFor(backend, modelId), thinkingId)])].join(" · ");
}
