import { useShallow } from "zustand/react/shallow";
import { useWorkspaceStore } from "../workspace.ts";
import type { WorkspaceState } from "../workspace-state.ts";
import { emptyTranscript } from "./entries.ts";

export const draftOf = (id: string) => (state: WorkspaceState) => state.drafts[id] ?? "";
export const entryOf = (id: string, entryId: string) => (state: WorkspaceState) => state.transcripts.get(id)?.byId.get(entryId);
export const entriesOf = (id: string) => (state: WorkspaceState) => {
  const { ids, byId } = state.transcripts.get(id) ?? emptyTranscript;
  return ids.map(key => byId.get(key)!);
};

export function useEntryOrder(id: string) {
  return useWorkspaceStore(state => (state.transcripts.get(id) ?? emptyTranscript).order);
}

export function useEntryIds(id: string) {
  return useWorkspaceStore(state => (state.transcripts.get(id) ?? emptyTranscript).ids);
}

// A selector runs on every store notification. Only regroup when its source array changes.
function byDiscussion<T extends { discussionId: string }>() {
  const groups = new WeakMap<T[], Map<string, T[]>>();
  const empty: T[] = [];
  return (items: T[], id: string) => {
    let grouped = groups.get(items);
    if (!grouped) {
      grouped = Map.groupBy(items, item => item.discussionId);
      groups.set(items, grouped);
    }
    return grouped.get(id) ?? empty;
  };
}

const runsOf = byDiscussion<WorkspaceState["runs"][number]>();
const requestsOf = byDiscussion<WorkspaceState["requests"][number]>();

export function useRuns(id: string) {
  return useWorkspaceStore(useShallow(state => runsOf(state.runs, id)));
}

export function useRequests(id: string) {
  return useWorkspaceStore(useShallow(state => requestsOf(state.requests, id)));
}

const noReplies: readonly string[] = [];

/** The quick replies that go along with the next message. */
export const useSelectedReplies = (discussionId: string) => useWorkspaceStore((state) => state.selectedReplies[discussionId] ?? noReplies);
