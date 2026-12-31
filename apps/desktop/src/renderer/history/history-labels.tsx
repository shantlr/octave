import { labelsOf, outcomeNames, type HistorySession } from "./history-model.ts";

export function Labels({ session }: { session: HistorySession }) {
  return labelsOf(session).map((label) => <span key={label} className="history-label" data-outcome={label}>{outcomeNames[label]}</span>);
}
