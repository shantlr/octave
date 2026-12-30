import type { WorkspaceEvent } from "@octave/contracts";
import { useEffect, useEffectEvent, useLayoutEffect } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { createDrafts, draftId, type DraftActions, type DraftPlace } from "./drafts.ts";
import { initialState, reduce, visibleThread, type Action, type WorkspaceState } from "./workspace-state.ts";

interface WorkspaceActions extends DraftActions {
  dispatch: (action: Action) => void;
}

// Each Electron window has its own renderer and event sequence.
export const useWorkspaceStore = create<WorkspaceState & WorkspaceActions>((set, get) => {
  const dispatch = (action: Action) => set(state => reduce(state, action));
  return { ...initialState, dispatch, ...createDrafts(get, dispatch, () => window.octave) };
});

const selectionKey = "octave.sessionSelection";

function savedSelection() {
  try {
    const saved = JSON.parse(localStorage.getItem(selectionKey) ?? "null");
    if (typeof saved?.mainId === "string" && typeof saved.threadId === "string") {
      return { mainId: saved.mainId, threadId: saved.threadId };
    }
  } catch {
    // Storage can be unavailable or contain an unreadable preference.
  }
  return undefined;
}

useWorkspaceStore.subscribe((state, previous) => {
  if (state.selectedId === previous.selectedId && state.tabs === previous.tabs &&
      state.workspace?.discussions === previous.workspace?.discussions) return;
  const mainId = state.selectedId;
  const threadId = visibleThread(state);
  if (previous.workspace && mainId === previous.selectedId && threadId === visibleThread(previous)) return;
  try {
    if (mainId) localStorage.setItem(selectionKey, JSON.stringify({ mainId, threadId }));
    else localStorage.removeItem(selectionKey);
  } catch {
    // Navigation still works when the profile cannot save preferences.
  }
});

/** The text of an editor, which stays in the window for as long as the editor is there. */
export function useDraft(place: DraftPlace) {
  const id = draftId(place);
  const text = useWorkspaceStore(state => state.drafts[id]);
  const hasFailed = useWorkspaceStore(state => state.failedDrafts.has(id));
  const editDraft = useWorkspaceStore(state => state.editDraft);
  const retain = useEffectEvent(() => useWorkspaceStore.getState().retainDraft(place));
  useLayoutEffect(() => retain(), [id]);
  return {
    id,
    text: text ?? "",
    isLoaded: text !== undefined,
    problem: !hasFailed ? "" : text === undefined ? "Your draft could not be loaded. Close this and open it again." : "Your last change was not saved.",
    edit: (next: string) => void editDraft(place, next),
  };
}

export function useWorkspace() {
  const state = useWorkspaceStore(useShallow(({ selectedId, projectAt, ideasAt, newProjectVisit, coreStopped, memoryVersion, tabs }) =>
    ({ selectedId, projectAt, ideasAt, newProjectVisit, coreStopped, memoryVersion, tabs })));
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
        dispatch({ type: "loaded", workspace, saved: useWorkspaceStore.getState().workspace ? undefined : savedSelection() });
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
