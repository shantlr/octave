import type { WorkspaceEvent, WorkspaceSnapshot } from "@octave/contracts";
import { useEffect, useReducer } from "react";

export interface WorkspaceState {
  workspace: WorkspaceSnapshot | undefined;
  selectedId: string | undefined;
  /** Discussions with replies that arrived while another one was open. */
  unread: ReadonlySet<string>;
  /** Set when an event is missing. The next snapshot repairs it. */
  isStale: boolean;
  coreStopped: boolean;
}

type Action =
  | { type: "loaded"; workspace: WorkspaceSnapshot }
  | { type: "event"; event: WorkspaceEvent }
  | { type: "selected"; discussionId: string }
  | { type: "draft"; discussionId: string; text: string }
  | { type: "core-stopped" };

const initialState: WorkspaceState = { workspace: undefined, selectedId: undefined, unread: new Set(), isStale: false, coreStopped: false };

export function useWorkspace() {
  const [state, dispatch] = useReducer(reduce, initialState);

  useEffect(() => window.octave.onCoreStopped(() => dispatch({ type: "core-stopped" })), []);

  useEffect(() => {
    let isCurrent = true;
    let early: WorkspaceEvent[] | undefined = [];
    // Listening starts before the snapshot is requested, so nothing falls between the two.
    const stop = window.octave.onWorkspaceEvent((event) => {
      if (early) early.push(event);
      else dispatch({ type: "event", event });
    });
    window.octave.getWorkspace().then(
      (workspace) => {
        if (!isCurrent) return;
        dispatch({ type: "loaded", workspace });
        for (const event of early ?? []) dispatch({ type: "event", event });
        early = undefined;
      },
      () => isCurrent && dispatch({ type: "core-stopped" }),
    );
    return () => {
      isCurrent = false;
      stop();
    };
  }, [state.isStale]);

  return [state, dispatch] as const;
}

export function reduce(state: WorkspaceState, action: Action): WorkspaceState {
  switch (action.type) {
    case "loaded": {
      // Text on screen is newer than a snapshot that repairs a gap.
      const workspace = { ...action.workspace, drafts: { ...action.workspace.drafts, ...state.workspace?.drafts } };
      return { ...state, workspace, isStale: false, selectedId: state.selectedId ?? workspace.discussions[0]?.id };
    }
    case "selected": {
      const unread = new Set(state.unread);
      unread.delete(action.discussionId);
      return { ...state, selectedId: action.discussionId, unread };
    }
    case "draft": {
      if (!state.workspace) return state;
      const drafts = { ...state.workspace.drafts, [action.discussionId]: action.text };
      return { ...state, workspace: { ...state.workspace, drafts } };
    }
    case "core-stopped":
      return { ...state, coreStopped: true };
    case "event": {
      const { workspace } = state;
      if (!workspace || action.event.sequence <= workspace.sequence) return state;
      if (action.event.sequence !== workspace.sequence + 1) return { ...state, isStale: true };
      return { ...state, workspace: applyEvent(workspace, action.event), unread: markUnread(state, action.event) };
    }
  }
}

function applyEvent(workspace: WorkspaceSnapshot, event: WorkspaceEvent): WorkspaceSnapshot {
  const next = { ...workspace, sequence: event.sequence };
  switch (event.type) {
    case "entry.added":
      return { ...next, entries: [...workspace.entries, event.entry] };
    case "entry.appended":
      return { ...next, entries: workspace.entries.map((entry) => (entry.id === event.entryId ? { ...entry, text: entry.text + event.text } : entry)) };
    case "run.changed":
      return { ...next, runs: upsert(workspace.runs, event.run) };
    case "request.changed":
      return { ...next, requests: upsert(workspace.requests, event.request) };
  }
}

function upsert<Item extends { id: string }>(items: Item[], item: Item) {
  return items.some(({ id }) => id === item.id) ? items.map((other) => (other.id === item.id ? item : other)) : [...items, item];
}

function markUnread({ unread, selectedId }: WorkspaceState, event: WorkspaceEvent) {
  const discussionId = event.type === "entry.appended" ? event.discussionId : event.type === "entry.added" ? event.entry.discussionId : undefined;
  return discussionId === undefined || discussionId === selectedId || unread.has(discussionId) ? unread : new Set(unread).add(discussionId);
}
