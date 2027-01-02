import type { OctaveBridge, WorkspaceEvent, WorkspaceView } from "@octave/contracts";
import { hasContent, hasIdeas, ideasKey, visibleThread, type Action, type WorkspaceState } from "./workspace-state.ts";

interface Options {
  bridge: Pick<OctaveBridge, "getWorkspace" | "getDiscussion" | "onWorkspaceEvent"> & { ideas: Pick<OctaveBridge["ideas"], "get"> };
  get: () => WorkspaceState;
  dispatch: (action: Action) => void;
  /** What was on screen when the window was last open. */
  savedSelection: () => { mainId: string; threadId: string } | undefined;
}

/** A missing event makes itself known with the next one. Only when there is none does this find it. */
const patience = 2000;

/**
 * Keeps the window in step with the core, and brings in what somebody opens.
 * An answer can overtake the events before it, so it waits for them. The events after it follow it once more.
 */
export function createLoader({ bridge, get, dispatch, savedSelection }: Options) {
  let stopped = true;
  /** Events during a reload. The snapshot can already include some of them. */
  let queue: WorkspaceEvent[] | undefined;
  /** By key. A reload drops all of them, and whoever still needs one asks again. */
  let loads = new Map<string, { answer?: { sequence: number; action: (later: WorkspaceEvent[]) => Action } }>();
  /** Since the oldest load began. */
  let recent: WorkspaceEvent[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Projects whose Ideas are on screen. One is here twice while its dialog opens again before it has left. */
  const openIdeas: string[] = [];

  function view(): WorkspaceView {
    const state = get();
    const { workspace, drafts } = state;
    const saved = workspace ? undefined : savedSelection();
    const shown = workspace ? [state.selectedId, visibleThread(state)] : [saved?.mainId, saved?.threadId];
    return {
      opened: [...new Set(shown.filter((id) => id !== undefined))],
      ideas: [...new Set(openIdeas)],
      // A message that came back while events were lost is in one of these.
      drafts: [...new Set(workspace?.steers.map(({ discussionId }) => discussionId).filter((id) => drafts[id] !== undefined))],
      ...(workspace && { since: state.sequence }),
    };
  }

  async function reload() {
    const events: WorkspaceEvent[] = [];
    queue = events;
    loads = new Map();
    recent = [];
    clearTimeout(timer);
    // The window can begin again, as it does twice in development. Then another reload has taken over.
    const isOver = () => stopped || queue !== events;
    try {
      const workspace = await bridge.getWorkspace(view());
      if (isOver()) return;
      dispatch({ type: "loaded", workspace, saved: get().workspace ? undefined : savedSelection() });
      queue = undefined;
      for (const event of events) receive(event);
    } catch {
      if (!isOver()) dispatch({ type: "core-stopped" });
    }
  }

  function receive(event: WorkspaceEvent) {
    if (queue) return void queue.push(event);
    if (loads.size) recent.push(event);
    dispatch({ type: "event", event });
    if (get().isStale) void reload();
    else settle();
  }

  function settle() {
    clearTimeout(timer);
    for (const [key, { answer }] of loads) {
      if (!answer) continue;
      if (answer.sequence > get().sequence) {
        clearTimeout(timer);
        timer = setTimeout(() => {
          dispatch({ type: "gap-found" });
          void reload();
        }, patience);
        continue;
      }
      loads.delete(key);
      dispatch(answer.action(recent));
    }
    if (!loads.size) recent = [];
  }

  function load<Answer extends { sequence: number }>(key: string, request: () => Promise<Answer | null>, action: (answer: Answer, later: WorkspaceEvent[]) => Action) {
    if (stopped || queue || loads.has(key) || get().failedLoads.has(key)) return;
    const entry: { answer?: { sequence: number; action: (later: WorkspaceEvent[]) => Action } } = {};
    loads.set(key, entry);
    request().catch(() => null).then((answer) => {
      if (stopped || loads.get(key) !== entry) return;
      if (answer) entry.answer = { sequence: answer.sequence, action: (later) => action(answer, later) };
      else {
        loads.delete(key);
        dispatch({ type: "load-failed", key });
      }
      settle();
    });
  }

  return {
    start() {
      stopped = false;
      const stop = bridge.onWorkspaceEvent(receive);
      void reload();
      return () => {
        stopped = true;
        clearTimeout(timer);
        stop();
      };
    },
    /** Once for as long as it is needed. The content arrives in the state. */
    discussion(id: string) {
      if (get().workspace && !hasContent(get().workspace, id)) load(id, () => bridge.getDiscussion(id), (content, later) => ({ type: "content", content, later }));
    },
    /** Keeps them across reloads until the returned function is called, so that nobody loses the note they are writing. */
    showIdeas(projectId: string) {
      openIdeas.push(projectId);
      return () => void openIdeas.splice(openIdeas.indexOf(projectId), 1);
    },
    ideas(projectId: string) {
      if (get().workspace && !hasIdeas(get().workspace, projectId)) load(ideasKey(projectId), () => bridge.ideas.get(projectId), (ideas, later) => ({ type: "ideas", projectId, ideas, later }));
    },
  };
}

export type Loader = ReturnType<typeof createLoader>;
