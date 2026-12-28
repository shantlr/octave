import type { WorkspaceEvent } from "@octave/contracts";
import { useEffect } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { initialState, reduce, type Action, type WorkspaceState } from "./workspace-state.ts";

interface WorkspaceActions {
  dispatch: (action: Action) => void;
  editDraft: (discussionId: string, text: string) => Promise<void>;
}

// Each Electron window has its own renderer and event sequence.
export const useWorkspaceStore = create<WorkspaceState & WorkspaceActions>((set) => {
  const dispatch = (action: Action) => set(state => reduce(state, action));
  // Save responses can outlive the composer, including a switch away and back.
  const pending = new Map<string, symbol>();
  async function editDraft(discussionId: string, text: string) {
    const edit = Symbol();
    pending.set(discussionId, edit);
    dispatch({ type: "draft", discussionId, text });
    const result = await window.octave.saveDraft(discussionId, text).catch(() => undefined);
    if (pending.get(discussionId) !== edit) return;
    pending.delete(discussionId);
    if (result?.status !== "saved") dispatch({ type: "draft-save-failed", discussionId, text });
  }
  return { ...initialState, dispatch, editDraft };
});

export function useWorkspace() {
  const state = useWorkspaceStore(useShallow(({ selectedId, projectAt, ideasAt, coreStopped, memoryVersion }) =>
    ({ selectedId, projectAt, ideasAt, coreStopped, memoryVersion })));
  const workspace = useWorkspaceStore(useShallow(({ workspace }) => {
    if (!workspace) return undefined;
    const { projects, discussions, sidebarWidth } = workspace;
    return { projects, discussions, sidebarWidth };
  }));
  const dispatch = useWorkspaceStore(state => state.dispatch);

  useEffect(() => window.octave.onCoreStopped(() => dispatch({ type: "core-stopped" })), [dispatch]);
  useEffect(() => {
    let current = true;
    let queue: WorkspaceEvent[] | undefined;
    // Keep listening across repairs. A snapshot can already include some buffered events.
    async function load() {
      queue = [];
      try {
        const workspace = await window.octave.getWorkspace();
        if (!current) return;
        dispatch({ type: "loaded", workspace });
        const pending = queue;
        queue = undefined;
        for (const event of pending) receive(event);
      } catch {
        if (current) dispatch({ type: "core-stopped" });
      }
    }
    function receive(event: WorkspaceEvent) {
      if (queue) return void queue.push(event);
      dispatch({ type: "event", event });
      if (useWorkspaceStore.getState().isStale) void load();
    }
    const stop = window.octave.onWorkspaceEvent(receive);
    void load();
    return () => {
      current = false;
      stop();
    };
  }, [dispatch]);

  return [{ ...state, workspace }, dispatch] as const;
}

/** Only mounted below the loaded screen. Keep a field selection stable across unrelated events. */
export function useWorkspaceFields<T>(select: (workspace: NonNullable<WorkspaceState["workspace"]>) => T) {
  return useWorkspaceStore(useShallow(state => select(state.workspace!)));
}
