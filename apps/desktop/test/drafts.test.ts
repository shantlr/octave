import type { OctaveBridge } from "@octave/contracts";
import { beforeEach, expect, test } from "vitest";
import { createDrafts, draftId, type DraftPlace } from "../src/renderer/drafts.ts";
import { initialState, reduce, type WorkspaceState } from "../src/renderer/workspace-state.ts";

/** A core whose answers the test can hold back. It takes in what arrives in order, as the real one does. */
let disk: Map<string, string>;
let isBroken: boolean;
let answer: () => Promise<void>;
let state: WorkspaceState;
let drafts: ReturnType<typeof createDrafts>;

const get = (place: DraftPlace) => {
  const text = disk.get(draftId(place)) ?? "";
  return isBroken ? Promise.reject(new Error("Broken")) : answer().then(() => ({ status: "loaded", text }));
};
const save = (place: DraftPlace, text: string) => {
  if (isBroken) return Promise.reject(new Error("Broken"));
  disk.set(draftId(place), text);
  return answer().then(() => ({ status: "saved" }));
};

beforeEach(() => {
  disk = new Map();
  isBroken = false;
  answer = () => Promise.resolve();
  state = initialState;
  drafts = createDrafts(() => state, (action) => {
    state = reduce(state, action);
  }, () => ({ getDraft: get, saveDraft: save, prompts: { get, save } }) as unknown as OctaveBridge);
});

const settle = () => new Promise((resolve) => setTimeout(resolve));
const shown = (place: DraftPlace) => state.drafts[draftId(place)];
async function open(place: DraftPlace) {
  const close = drafts.retainDraft(place);
  await settle();
  return close;
}

test("places never share a draft", () => {
  const places: DraftPlace[] = ["d", "e", ...["p", "q"].flatMap((projectId): DraftPlace[] => [
    { type: "discussion", projectId }, { type: "implementation", projectId }, { type: "idea", projectId },
    { type: "quick-fix", projectId, discussionId: null }, { type: "quick-fix", projectId, discussionId: "d" }, { type: "quick-fix", projectId, discussionId: "e" },
  ])];
  expect(new Set(places.map(draftId)).size).toBe(places.length);
});

test("a closed editor leaves nothing in the window once its text is saved, and gets it back from disk", async () => {
  for (let round = 0; round < 50; round += 1) {
    const place = { type: "discussion", projectId: `p${round}` } as const;
    const close = await open(place);
    void drafts.editDraft(place, `Text ${round}`);
    close();
    // Closing does not wait, so the copy here is still the only one that is known to be right.
    expect(shown(place)).toBe(`Text ${round}`);
    await settle();
  }
  expect(state.drafts).toEqual({});
  await open({ type: "discussion", projectId: "p7" });
  expect(state.drafts).toEqual({ [draftId({ type: "discussion", projectId: "p7" })]: "Text 7" });
});

test("a text whose save failed stays in the window until it is saved", async () => {
  const close = await open("a");
  isBroken = true;
  await drafts.editDraft("a", "Only here");
  expect(state.failedDrafts).toEqual(new Set(["a"]));
  close();
  await settle();
  expect(shown("a")).toBe("Only here");
  isBroken = false;
  (await open("a"))();
  await settle();
  expect(disk.get("a")).toBe("Only here");
  expect(state).toMatchObject({ drafts: {}, failedDrafts: new Set() });
});

test("a cleared draft stays empty when an earlier save is answered late, or fails late", async () => {
  for (const isFailure of [false, true]) {
    const close = await open("a");
    const late = Promise.withResolvers<void>();
    answer = () => late.promise;
    const first = drafts.editDraft("a", "Earlier");
    answer = () => Promise.resolve();
    await drafts.editDraft("a", "");
    close();
    expect(state.drafts).toEqual({});
    const again = await open("a");
    if (isFailure) late.reject(new Error("Late"));
    else late.resolve();
    await first;
    expect(shown("a")).toBe("");
    expect(state.failedDrafts).toEqual(new Set());
    expect(disk.get("a")).toBe("");
    again();
  }
});

test("only what was submitted is cleared, also where the last save had failed", async () => {
  await open("a");
  await drafts.editDraft("a", "One two");
  drafts.clearSubmitted("a", "One");
  expect(shown("a")).toBe("One two");
  disk.set("a", "Older");
  drafts.clearSubmitted("a", "One two");
  await settle();
  expect(shown("a")).toBe("");
  // Otherwise the older text would come back with the next opening.
  expect(disk.get("a")).toBe("");
});

test("what is typed before the saved text arrives joins it", async () => {
  disk.set("a", "Saved");
  drafts.retainDraft("a");
  void drafts.editDraft("a", "T");
  void drafts.editDraft("a", "Ty");
  expect(disk.get("a")).toBe("Saved");
  await settle();
  expect(shown("a")).toBe("Saved\n\nTy");
  expect(disk.get("a")).toBe("Saved\n\nTy");
});

test("a text that could not be read is never overwritten", async () => {
  disk.set("a", "Saved");
  isBroken = true;
  const close = await open("a");
  expect(shown("a")).toBeUndefined();
  expect(state.failedDrafts).toEqual(new Set(["a"]));
  await expect(drafts.changeDraft("a", (text) => `${text}!`)).rejects.toThrow();
  close();
  isBroken = false;
  await open("a");
  expect(shown("a")).toBe("Saved");
  expect(state.failedDrafts).toEqual(new Set());
});

test("an addition reaches a draft whose editor is gone", async () => {
  disk.set("a", "Saved");
  await drafts.changeDraft("a", (text) => `${text} and more`);
  expect(disk.get("a")).toBe("Saved and more");
  expect(state.drafts).toEqual({});
});

test("a message without an answer stays for a retry after the editor closes, until it is sent", async () => {
  const close = await open("a");
  await drafts.editDraft("a", "Sent?");
  // The core took it, and only the answer got lost.
  disk.delete("a");
  drafts.holdDraft("a", "Sent?");
  close();
  await settle();
  const again = await open("a");
  expect(shown("a")).toBe("Sent?");
  drafts.clearSubmitted("a", "Sent?");
  again();
  await settle();
  expect(state.drafts).toEqual({});
  expect(disk.get("a")).toBe("");
});
