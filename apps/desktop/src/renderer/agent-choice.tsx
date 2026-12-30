import { configurableAgents, offeredAgents, thinkingLevelsFor, type AgentBackend, type AgentCatalog, type AgentDefault, type AgentSelection, type ResendSteerResult, type Run, type ResolveSteerResult, type RunFailure, type RunPause, type SelectionProblem, type SteerResult, type SubmitResult, type UnavailableReason } from "@octave/contracts";
import { useEffect, type ComponentProps } from "react";
import { ClaudeDefault, ModelLogo } from "./model-label.tsx";
import { isClaudeDefault } from "./model-options.ts";
import { Select } from "./select.tsx";

const unavailable: Record<UnavailableReason, string> = {
  "not-installed": "not installed",
  "signed-out": "signed out",
  "billing-unclear": "billing unclear",
  "start-failed": "did not start",
  "start-timeout": "did not start in time",
};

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
  if (agents.some(({ availability, isOff }) => !isOff && (availability.status === "unchecked" || availability.status === "checking"))) return "Checking this Mac for agents…";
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
};

/** `hasWorked` when the agent got the message earlier in the same run, before the connection broke. */
export function explainFailure({ failure, accountProblem }: Pick<Run, "failure" | "accountProblem">, name: string, hasWorked: boolean) {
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

/** The same on a closed picker, where Claude's own default is short. */
export function AgentLabel({ catalog, agent }: { catalog: AgentCatalog; agent: AgentSelection }) {
  if (agent.modelId === null || !isClaudeDefault(catalog, agent)) return describeAgent(catalog, agent);
  const backend = catalog.backends.find(({ id }) => id === agent.backendId);
  return <><ClaudeDefault />{agent.thinkingId !== null && ` · ${backend ? nameOf(thinkingLevelsFor(backend, agent.modelId), agent.thinkingId) : agent.thinkingId}`}</>;
}

/** Keeps the agents apart from the other choices in the same list. */
const agentPrefix = "agent:";
const agentValue = (backendId: string) => `${agentPrefix}${backendId}`;

interface AgentFieldsProps {
  label?: string;
  hint?: string;
  emptySelection?: string;
  showOptions?: boolean;
  catalog: AgentCatalog;
  /** An agent, or the value of one of the other options. */
  value: AgentSelection | string;
  /** Choices besides an agent, such as following the default. */
  others: { value: string; label: string }[];
  onChange: (value: AgentSelection | string) => void;
}

/** Only for a choice that was made before its agent went away. No list offers it. */
function nameUnoffered(backend: AgentBackend | undefined, id: string) {
  if (!backend) return `${id} (no longer offered)`;
  if (backend.isOff) return `${backend.name} (turned off)`;
  return backend.availability.status === "unavailable" ? `${backend.name} (${unavailable[backend.availability.reason]})` : backend.name;
}

/** Offers only agents that are ready and turned on. A saved choice that disappeared stays visible until the user replaces it. */
export function AgentFields({ label = "Agent", hint, emptySelection, showOptions = true, catalog, value, others, onChange }: AgentFieldsProps) {
  useEffect(() => void window.octave.refreshCatalog().catch(() => {}), []);

  const selection = typeof value === "string" ? undefined : value;
  const backend = catalog.backends.find((candidate) => candidate.id === selection?.backendId);
  const offered = offeredAgents(catalog);
  const noAgents = explainNoAgents(catalog);
  const levels = backend ? thinkingLevelsFor(backend, selection!.modelId) : [];
  const status = backend?.availability.status;

  return (
    <div className="agent-fields">
      <Select
        label={label}
        hint={hint}
        value={selection ? agentValue(selection.backendId) : (value as string)}
        options={[
          ...others,
          ...offered.map(({ id, name }) => ({ value: agentValue(id), label: name })),
          ...(selection && !offered.some(({ id }) => id === selection.backendId) ? [{ value: agentValue(selection.backendId), label: nameUnoffered(backend, selection.backendId) }] : []),
        ]}
        onChange={(chosen) => onChange(chosen.startsWith(agentPrefix) ? { backendId: chosen.slice(agentPrefix.length), modelId: null, thinkingId: null } : chosen)}
      />
      {noAgents && <p className="no-agents" role="status">{noAgents}</p>}
      {showOptions && <>
        <Options
          label="Model"
          icon={backend?.models.length ? <ModelLogo agent={selection!} /> : undefined}
          shown={backend?.models.length && isClaudeDefault(catalog, selection ?? null) ? <ClaudeDefault /> : undefined}
          options={backend?.models ?? []}
          value={selection?.modelId ?? null}
          fallback={defaultLabel(backend?.models, backend?.defaults.modelId)}
          empty={emptySelection ?? emptyLabel(selection, status)}
          onChange={(modelId) => {
            const isKept = thinkingLevelsFor(backend!, modelId).some((level) => level.id === selection!.thinkingId);
            onChange({ ...selection!, modelId, thinkingId: isKept ? selection!.thinkingId : null });
          }}
        />
        <Options
          label="Thinking level"
          options={levels}
          value={selection?.thinkingId ?? null}
          fallback={defaultLabel(levels, selection?.modelId === null ? backend?.defaults.thinkingId : null)}
          empty={emptySelection ?? emptyLabel(selection, status)}
          onChange={(thinkingId) => onChange({ ...selection!, thinkingId })}
        />
      </>}
    </div>
  );
}

const defaultLabel = (options: { id: string; name: string }[] | undefined, id: string | null | undefined) => (id ? `Default (${nameOf(options ?? [], id)})` : "Default");

function emptyLabel(selection: AgentSelection | undefined, status: AgentBackend["availability"]["status"] | undefined) {
  if (!selection) return "–";
  if (status === "checking" || status === "unchecked") return "Checking…";
  return status === "available" ? "Not adjustable" : "Not available";
}

interface OptionsProps extends Pick<ComponentProps<typeof Select>, "icon" | "shown"> {
  label: string;
  options: { id: string; name: string; description?: string }[];
  value: string | null;
  fallback: string;
  empty: string;
  onChange: (id: string | null) => void;
}

function Options({ icon, shown, label, options, value, fallback, empty, onChange }: OptionsProps) {
  const isMissing = value !== null && !options.some((option) => option.id === value);
  const isEmpty = options.length === 0 && !isMissing;
  return (
    <Select
      label={label}
      icon={icon}
      shown={shown}
      disabled={isEmpty}
      value={value ?? ""}
      options={[
        { value: "", label: isEmpty ? empty : fallback },
        ...options.map(({ id, name, description }) => ({ value: id, label: name, description })),
        ...(isMissing ? [{ value, label: `${value} (no longer offered)` }] : []),
      ]}
      onChange={(chosen) => onChange(chosen === "" ? null : chosen)}
    />
  );
}
