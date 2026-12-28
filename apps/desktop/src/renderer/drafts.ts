import { returnToDraft, type OctaveBridge, type PromptPlace } from "@octave/contracts";
import type { Action, WorkspaceState } from "./workspace-state.ts";

/** The message of a session, by the ID of its discussion, or a prompt in a dialog. */
export type DraftPlace = string | PromptPlace;

/** The names of the parts have no space in them, and the ID of a discussion never starts like this. */
export function draftId(place: DraftPlace) {
  if (typeof place === "string") return place;
  return `prompt ${place.type} ${place.projectId} ${place.type === "quick-fix" ? (place.discussionId ?? "") : ""}`;
}

export interface DraftActions {
  /** Keeps a draft in the window while an editor shows it. Returns how to let it go. */
  retainDraft: (place: DraftPlace) => () => void;
  /** Shows the text at once and saves it. Resolves when the save has ended, also when it failed. */
  editDraft: (place: DraftPlace, text: string) => Promise<void>;
  /** For whatever adds to a draft that may not be on screen any more. `change` returns nothing to leave it. */
  changeDraft: (place: DraftPlace, change: (text: string) => string | undefined) => Promise<void>;
  /** What is written there now, without keeping it. */
  readDraft: (place: DraftPlace) => Promise<string>;
  /** After an accepted message. Anything newer stays. */
  clearSubmitted: (place: DraftPlace, text: string) => void;
  /** Nobody knows whether this message arrived. The core may have cleared it, so only the window can offer it again. */
  holdDraft: (place: DraftPlace, text: string) => void;
}

/**
 * Every edit goes to the core at once and in order, so a slow answer cannot bring back older text there. The window keeps a copy
 * only while an editor shows it, or while it is newer than what is on disk.
 */
export function createDrafts(get: () => WorkspaceState, dispatch: (action: Action) => void, core: () => Pick<OctaveBridge, "getDraft" | "saveDraft" | "prompts">): DraftActions {
  const read = (place: DraftPlace) => (typeof place === "string" ? core().getDraft(place) : core().prompts.get(place));
  const save = (place: DraftPlace, text: string) => (typeof place === "string" ? core().saveDraft(place, text) : core().prompts.save(place, text));
  const editors = new Map<string, number>();
  const saving = new Map<string, symbol>();
  const loading = new Map<string, Promise<boolean>>();
  /** The copy here takes what is on disk into account, so it may replace it. */
  const loaded = new Set<string>();
  const held = new Set<string>();

  function release(id: string) {
    const { drafts, failedDrafts } = get();
    if (editors.has(id) || saving.has(id) || loading.has(id) || held.has(id)) return;
    if (failedDrafts.has(id) && drafts[id] !== undefined) return;
    loaded.delete(id);
    if (drafts[id] !== undefined || failedDrafts.has(id)) dispatch({ type: "draft-released", id });
  }

  function load(place: DraftPlace): Promise<boolean> {
    const id = draftId(place);
    if (loaded.has(id)) return Promise.resolve(true);
    const running = loading.get(id);
    if (running) return running;
    const work = (async () => {
      const result = await read(place).catch(() => undefined);
      loading.delete(id);
      if (result?.status !== "loaded") {
        dispatch({ type: "draft-failed", id });
        return false;
      }
      // A quick hand can type before the answer is here.
      const typed = get().drafts[id];
      loaded.add(id);
      if (typed) void editDraft(place, typed === result.text ? typed : returnToDraft(result.text, typed));
      else dispatch({ type: "draft", id, text: result.text });
      release(id);
      return true;
    })();
    loading.set(id, work);
    return work;
  }

  async function editDraft(place: DraftPlace, text: string) {
    const id = draftId(place);
    held.delete(id);
    dispatch({ type: "draft", id, text });
    // Until the old text is known, saving would replace it unseen.
    if (!loaded.has(id)) return void (await load(place));
    const edit = Symbol();
    saving.set(id, edit);
    const result = await save(place, text).catch(() => undefined);
    // Only the latest edit decides. Answers can come late, also after the editor was closed and opened again.
    if (saving.get(id) !== edit) return;
    saving.delete(id);
    if (result?.status !== "saved") dispatch({ type: "draft-failed", id });
    release(id);
  }

  /** Also with every closing and opening, so a failure that has passed does not need another key press. */
  function retry(place: DraftPlace) {
    const id = draftId(place);
    const text = get().drafts[id];
    if (loaded.has(id) && text !== undefined && get().failedDrafts.has(id)) void editDraft(place, text);
  }

  function retainDraft(place: DraftPlace) {
    const id = draftId(place);
    editors.set(id, (editors.get(id) ?? 0) + 1);
    if (loaded.has(id)) retry(place);
    else void load(place);
    let isRetained = true;
    return () => {
      if (!isRetained) return;
      isRetained = false;
      const others = editors.get(id)! - 1;
      if (others > 0) return void editors.set(id, others);
      editors.delete(id);
      retry(place);
      release(id);
    };
  }

  return {
    retainDraft,
    editDraft,
    async changeDraft(place, change) {
      const letGo = retainDraft(place);
      try {
        if (!(await load(place))) throw new Error("The draft could not be read");
        const text = change(get().drafts[draftId(place)] ?? "");
        if (text !== undefined) await editDraft(place, text);
      } finally {
        letGo();
      }
    },
    async readDraft(place) {
      const shown = get().drafts[draftId(place)];
      if (shown !== undefined) return shown;
      const result = await read(place);
      return result.status === "loaded" ? result.text : "";
    },
    clearSubmitted(place, text) {
      if (text !== "" && get().drafts[draftId(place)] === text) void editDraft(place, "");
    },
    holdDraft(place, text) {
      const id = draftId(place);
      const shown = get().drafts[id];
      if (shown !== undefined && shown !== text) return;
      loaded.add(id);
      held.add(id);
      if (shown === undefined) dispatch({ type: "draft", id, text });
    },
  };
}
