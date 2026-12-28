import { thinkingLevelsFor, type AgentBackend, type AgentCatalog, type AgentDefault, type AgentSelection, type ResendSteerResult, type ResolveSteerResult, type RunFailure, type RunPause, type SelectionProblem, type SteerResult, type SubmitResult, type UnavailableReason } from "@octave/contracts";
import { useEffect } from "react";
import { Select } from "./select.tsx";

const unavailable: Record<UnavailableReason, string> = {
  "not-installed": "not installed",
  "signed-out": "signed out",
  "billing-unclear": "billing unclear",
  "start-failed": "did not start",
  "start-timeout": "did not start in time",
};

export const problems: Record<SelectionProblem, string> = {
  "unknown-backend": "This agent is no longer offered. Choose another one.",
  "backend-unavailable": "Not available right now. Choose another agent, or open this choice to check again.",
  "unsupported-model": "This model is no longer offered. Choose another one.",
  "unsupported-thinking": "This thinking level is not offered for the model. Choose another one.",
};

/** Why a message was not sent, and what to do about it. */
export function explainRejection(result: Extract<SubmitResult, { status: "rejected" }>) {
  if (result.reason === "decisions-too-long") return `Decisions take ${result.characters.toLocaleString("en")} of ${result.limit.toLocaleString("en")} characters. Shorten or withdraw some in Handoff.`;
  if (result.reason === "workspace-unavailable") return "The checkout is not ready, so nothing was sent.";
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

const nameOf = (options: { id: string; name: string }[], id: string) => options.find((option) => option.id === id)?.name ?? id;

export function describeAgent({ backends }: AgentCatalog, selection: AgentDefault) {
  if (!selection) return "Ask each time";
  const backend = backends.find(({ id }) => id === selection.backendId);
  if (!backend) return selection.backendId;
  const { modelId, thinkingId } = selection;
  return [backend.name, ...(modelId === null ? [] : [nameOf(backend.models, modelId)]), ...(thinkingId === null ? [] : [nameOf(thinkingLevelsFor(backend, modelId), thinkingId)])].join(" · ");
}

/** Keeps the agents apart from the other choices in the same list. */
const agentPrefix = "agent:";
const agentValue = (backendId: string) => `${agentPrefix}${backendId}`;

interface AgentFieldsProps {
  label?: string;
  hint?: string;
  emptySelection?: string;
  catalog: AgentCatalog;
  /** An agent, or the value of one of the other options. */
  value: AgentSelection | string;
  /** Choices besides an agent, such as following the default. */
  others: { value: string; label: string }[];
  onChange: (value: AgentSelection | string) => void;
}

/** Offers only what the backends report. A saved choice that disappeared stays visible until the user replaces it. */
export function AgentFields({ label = "Agent", hint, emptySelection, catalog, value, others, onChange }: AgentFieldsProps) {
  useEffect(() => void window.octave.refreshCatalog().catch(() => {}), []);

  const selection = typeof value === "string" ? undefined : value;
  const backend = catalog.backends.find((candidate) => candidate.id === selection?.backendId);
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
          ...catalog.backends.map(({ id, name, availability }) => ({
            value: agentValue(id),
            label: availability.status === "unavailable" ? `${name} (${unavailable[availability.reason]})` : name,
            disabled: availability.status === "unavailable",
          })),
          ...(selection && !backend ? [{ value: agentValue(selection.backendId), label: `${selection.backendId} (no longer offered)` }] : []),
        ]}
        onChange={(chosen) => onChange(chosen.startsWith(agentPrefix) ? { backendId: chosen.slice(agentPrefix.length), modelId: null, thinkingId: null } : chosen)}
      />
      <Options
        label="Model"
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
    </div>
  );
}

const defaultLabel = (options: { id: string; name: string }[] | undefined, id: string | null | undefined) => (id ? `Default (${nameOf(options ?? [], id)})` : "Default");

function emptyLabel(selection: AgentSelection | undefined, status: AgentBackend["availability"]["status"] | undefined) {
  if (!selection) return "–";
  if (status === "checking" || status === "unchecked") return "Checking…";
  return status === "available" ? "Not adjustable" : "Not available";
}

interface OptionsProps {
  label: string;
  options: { id: string; name: string; description?: string }[];
  value: string | null;
  fallback: string;
  empty: string;
  onChange: (id: string | null) => void;
}

function Options({ label, options, value, fallback, empty, onChange }: OptionsProps) {
  const isMissing = value !== null && !options.some((option) => option.id === value);
  const isEmpty = options.length === 0 && !isMissing;
  return (
    <Select
      label={label}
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
