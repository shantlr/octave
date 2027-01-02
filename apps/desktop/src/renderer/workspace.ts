import { useEffect, useEffectEvent, useLayoutEffect } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { createDrafts, draftId, type DraftActions, type DraftPlace } from "./drafts.ts";
import { createLoader, type Loader } from "./loader.ts";
import { hasContent, hasIdeas, ideasKey, initialState, reduce, visibleThread, type Action, type WorkspaceState } from "./workspace-state.ts";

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

let current: Loader | undefined;
/** One for the window. Made when it is first used, because tests read this file without a bridge. */
function loader() {
  const { dispatch } = useWorkspaceStore.getState();
  return (current ??= createLoader({ bridge: window.octave, get: useWorkspaceStore.getState, dispatch, savedSelection }));
}

export type Loading = "loading" | "failed" | undefined;

/** Loads whatever is missing for as long as somebody shows it, also again after a reload dropped it. */
function useLoad(key: string | undefined, isMissing: (state: WorkspaceState) => boolean, load: () => void): Loading {
  const status = useWorkspaceStore((state): Loading => (key === undefined || !isMissing(state) ? undefined : state.failedLoads.has(key) ? "failed" : "loading"));
  const generation = useWorkspaceStore(state => state.loadedCount);
  const start = useEffectEvent(load);
  useEffect(() => {
    if (status === "loading") start();
  }, [key, status, generation]);
  return status;
}

/** Messages, brief, mockups and everything else that belongs to a discussion. Undefined once it is here. */
export const useContent = (discussionId: string | undefined) =>
  useLoad(discussionId, ({ workspace }) => !hasContent(workspace, discussionId!), () => loader().discussion(discussionId!));

/** For a part of the screen that needs the messages of another discussion. */
export function LoadContent({ discussionId }: { discussionId: string }) {
  useContent(discussionId);
  return null;
}

export function useProjectIdeas(projectId: string) {
  useEffect(() => loader().showIdeas(projectId), [projectId]);
  return useLoad(ideasKey(projectId), ({ workspace }) => !hasIdeas(workspace, projectId), () => loader().ideas(projectId));
}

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
  const state = useWorkspaceStore(useShallow(({ selectedId, projectAt, newProjectVisit, coreStopped, memoryVersion, tabs }) =>
    ({ selectedId, projectAt, newProjectVisit, coreStopped, memoryVersion, tabs })));
  const workspace = useWorkspaceStore(useShallow(({ workspace }) => {
    if (!workspace) return undefined;
    const { projects, discussions, sidebarWidth } = workspace;
    return { projects, discussions, sidebarWidth };
  }));
  const dispatch = useWorkspaceStore(state => state.dispatch);

  useEffect(() => window.octave.onCoreStopped(() => dispatch({ type: "core-stopped" })), [dispatch]);
  useEffect(() => loader().start(), []);

  return [{ ...state, workspace }, dispatch] as const;
}

/** Only mounted below the loaded screen. Keep a field selection stable across unrelated events. */
export function useWorkspaceFields<T>(select: (workspace: NonNullable<WorkspaceState["workspace"]>) => T) {
  return useWorkspaceStore(useShallow(state => select(state.workspace!)));
}
