import { create } from "zustand";
import type { CompletionResults, MergeConflict } from "@octave/contracts";
import { useRepeatedLook } from "../looking.ts";

type Alert = MergeConflict & { error?: string; sending?: boolean; submissionId?: string };
const alerts = create<Record<string, Alert | undefined>>(() => ({}));

export function recordMerge(id: string, answer: CompletionResults["completion.merge"]) {
  if (answer.status === "merged") alerts.setState({ [id]: undefined });
  else if (answer.conflict) alerts.setState({ [id]: answer.conflict });
}

// Only poll checkouts that actually blocked a merge. Ignore looks started before a request or a newer merge.
export function useConflict(id: string) {
  const alert = alerts(state => state[id]);
  useRepeatedLook(alert && !alert.sending ? id : null, async () => {
    const result = await window.octave.completion.look(id).catch(() => undefined);
    return () => {
      if (!result || alerts.getState()[id] !== alert) return;
      const next = result.status === "found" && result.look.status === "open" ? result.look.preview.conflict : undefined;
      if (next?.version !== alert?.version) alerts.setState({ [id]: next && { ...next, error: changed } });
    };
  });
  return alert;
}

const changed = "The branches have changed. Check them again.";
export function explainResolution(answer: CompletionResults["completion.ask-resolution"] | undefined) {
  if (!answer) return "Could not confirm whether the prompt was sent. Check the discussion.";
  if (answer.status === "accepted") return "The agent was asked to resolve the conflicts.";
  if (answer.reason === "stale" || answer.reason === "not-applicable") return changed;
  if (answer.reason === "no-agent") return "Choose an agent in the discussion first.";
  return "The agent was not asked. Try again.";
}

export async function resolveConflict(id: string, conflict: MergeConflict) {
  const current = alerts.getState()[id];
  if (current?.sending) return;
  const submissionId = current?.submissionId ?? `resolve-${crypto.randomUUID()}`;
  const pending = { ...conflict, sending: true, submissionId };
  if (current) alerts.setState({ [id]: pending });
  const result = await window.octave.completion.askResolution(id, submissionId, conflict.version).catch(() => undefined);
  if (alerts.getState()[id] === pending) {
    alerts.setState({ [id]: result?.status === "accepted" ? undefined : {
      ref: conflict.ref, version: conflict.version, error: explainResolution(result), ...(!result && { submissionId }),
    } });
  }
  return result;
}
