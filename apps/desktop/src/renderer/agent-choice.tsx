import { thinkingLevelsFor, type AgentBackend, type AgentCatalog, type AgentDefault, type AgentSelection, type RunFailure, type SelectionProblem, type SubmitResult, type UnavailableReason } from "@octave/contracts";
import { useEffect, useId } from "react";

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
  return result.reason in problems ? problems[result.reason as SelectionProblem] : "Your message was not sent.";
}

export const failures: Record<RunFailure, string> = {
  "not-installed": "The agent is not installed on this computer.",
  "start-failed": "The agent did not start.",
  "start-timeout": "The agent did not start in time.",
  "signed-out": "The agent is signed out.",
  "billing-unclear": "Octave could not tell how this would be billed, so nothing was sent.",
  "option-unavailable": "The agent no longer offers this model or thinking level.",
  "session-lost": "The agent lost its session. The next message starts a new one with a summary of this discussion.",
  "usage-limit": "The agent's usage limit is reached.",
  "token-limit": "The token limit for this reply is reached.",
  "no-progress": "The agent made no progress and was stopped.",
  "stopped-early": "The agent stopped before it finished.",
  "backend-error": "The agent reported an error.",
};

const nameOf = (options: { id: string; name: string }[], id: string) => options.find((option) => option.id === id)?.name ?? id;

export function describeAgent({ backends }: AgentCatalog, selection: AgentDefault) {
  if (!selection) return "Ask each time";
  const backend = backends.find(({ id }) => id === selection.backendId);
  if (!backend) return selection.backendId;
  const { modelId, thinkingId } = selection;
  return [backend.name, ...(modelId === null ? [] : [nameOf(backend.models, modelId)]), ...(thinkingId === null ? [] : [nameOf(thinkingLevelsFor(backend, modelId), thinkingId)])].join(" · ");
}

interface AgentFieldsProps {
  catalog: AgentCatalog;
  /** An agent, or the value of one of the other options. */
  value: AgentSelection | string;
  /** Choices besides an agent, such as following the default. */
  others: { value: string; label: string }[];
  onChange: (value: AgentSelection | string) => void;
}

/** Offers only what the backends report. A saved choice that disappeared stays visible until the user replaces it. */
export function AgentFields({ catalog, value, others, onChange }: AgentFieldsProps) {
  const id = useId();
  useEffect(() => void window.octave.refreshCatalog().catch(() => {}), []);

  const selection = typeof value === "string" ? undefined : value;
  const backend = catalog.backends.find((candidate) => candidate.id === selection?.backendId);
  const levels = backend ? thinkingLevelsFor(backend, selection!.modelId) : [];
  const status = backend?.availability.status;

  return (
    <div className="agent-fields">
      <div className="field">
        <label htmlFor={`${id}-backend`}>Agent</label>
        <select
          id={`${id}-backend`}
          value={selection ? `agent:${selection.backendId}` : (value as string)}
          onChange={({ target }) => onChange(target.value.startsWith("agent:") ? { backendId: target.value.slice(6), modelId: null, thinkingId: null } : target.value)}
        >
          {others.map((other) => (
            <option key={other.value} value={other.value}>
              {other.label}
            </option>
          ))}
          {catalog.backends.map((candidate) => (
            <option key={candidate.id} value={`agent:${candidate.id}`} disabled={candidate.availability.status === "unavailable"}>
              {candidate.name}
              {candidate.availability.status === "unavailable" && ` (${unavailable[candidate.availability.reason]})`}
            </option>
          ))}
          {selection && !backend && <option value={`agent:${selection.backendId}`}>{selection.backendId} (no longer offered)</option>}
        </select>
      </div>
      <Options
        label="Model"
        options={backend?.models ?? []}
        value={selection?.modelId ?? null}
        fallback={defaultLabel(backend?.models, backend?.defaults.modelId)}
        empty={emptyLabel(selection, status)}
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
        empty={emptyLabel(selection, status)}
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
  const id = useId();
  const isMissing = value !== null && !options.some((option) => option.id === value);
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} disabled={options.length === 0 && !isMissing} value={value ?? ""} onChange={({ target }) => onChange(target.value === "" ? null : target.value)}>
        <option value="">{options.length === 0 && !isMissing ? empty : fallback}</option>
        {options.map((option) => (
          <option key={option.id} value={option.id} title={option.description}>
            {option.name}
          </option>
        ))}
        {isMissing && <option value={value}>{value} (no longer offered)</option>}
      </select>
    </div>
  );
}
