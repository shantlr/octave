import { afterEach, expect, test, vi } from "vitest";
import { ensureSaved, hasUnsavedWords, leaveNote, writeNote } from "../../src/renderer/ideas/written-notes.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

test("finishing waits for edits made during a retry and reports their failure", async () => {
  const retry = Promise.withResolvers<{ status: string }>();
  const save = vi.fn().mockRejectedValue(new Error("Offline")).mockRejectedValueOnce(new Error("Offline")).mockReturnValueOnce(retry.promise);
  vi.stubGlobal("window", { octave: { ideas: { save } } });
  await writeNote("note", "project", "First", null, true);
  const finishing = ensureSaved("note");
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  await writeNote("note", "project", "Last", null, true);
  retry.resolve({ status: "accepted" });
  expect(await finishing).toBe(false);
  expect(hasUnsavedWords("note")).toBe(true);
});

/** A core that answers when it is told to. */
function fakeIdeas() {
  const kept = new Map<string, { text: string; isRemoved: boolean }>();
  const calls: { name: string; answer: (isWorking?: boolean) => Promise<void> }[] = [];
  const command = <Values extends unknown[]>(name: string, run: (...values: Values) => { status: string; reason?: string }) => (...values: Values) => {
    const reply = Promise.withResolvers<{ status: string; reason?: string }>();
    calls.push({
      name,
      answer: async (isWorking = true) => {
        if (isWorking) reply.resolve(run(...values));
        else reply.reject(new Error("Offline"));
        await new Promise((resolve) => setTimeout(resolve));
      },
    });
    return reply.promise;
  };
  const mark = (id: string, isRemoved: boolean) => {
    const idea = kept.get(id);
    if (!idea) return { status: "rejected", reason: "unknown-idea" };
    idea.isRemoved = isRemoved;
    return { status: "accepted" };
  };
  const ideas = {
    save: command("save", (id: string, _project: string, text: string) => {
      kept.set(id, { text, isRemoved: kept.get(id)?.isRemoved ?? false });
      return { status: "accepted" };
    }),
    remove: command("remove", (id: string) => mark(id, true)),
    restore: command("restore", (id: string) => mark(id, false)),
  };
  vi.stubGlobal("window", { octave: { ideas } });
  return { calls, texts: () => [...kept.values()].filter(({ isRemoved }) => !isRemoved).map(({ text }) => text) };
}

const writeNew = (id: string, text: string) => void writeNote(id, "project", text, null, false, true);

test("a new idea without words never reaches the core", () => {
  const { calls } = fakeIdeas();
  for (const text of [" ", " \n\t", ""]) writeNew("blank", text);
  leaveNote("blank");
  expect(calls).toEqual([]);
});

test("a cleared new idea waits for its late autosave and is then discarded", async () => {
  const { calls, texts } = fakeIdeas();
  writeNew("late", "Garden");
  writeNew("late", " \n");
  leaveNote("late");
  expect(calls.map(({ name }) => name)).toEqual(["save"]);
  await calls[0]!.answer();
  expect(calls.map(({ name }) => name)).toEqual(["save", "remove"]);
  await calls[1]!.answer();
  expect(texts()).toEqual([]);
  expect(calls).toHaveLength(2);
});

test("leaving tries once more when a discard failed", async () => {
  const { calls, texts } = fakeIdeas();
  writeNew("retry", "Garden");
  await calls[0]!.answer();
  writeNew("retry", "");
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  await calls[1]!.answer(false);
  expect(hasUnsavedWords("retry")).toBe(true);
  leaveNote("retry");
  await vi.waitFor(() => expect(calls.map(({ name }) => name)).toEqual(["save", "remove", "remove"]));
  await calls[2]!.answer();
  expect(texts()).toEqual([]);
  expect(hasUnsavedWords("retry")).toBe(false);
});

test("a first save that failed leaves nothing to discard", async () => {
  const { calls, texts } = fakeIdeas();
  writeNew("never", "Garden");
  await calls[0]!.answer(false);
  writeNew("never", "");
  leaveNote("never");
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  await calls[1]!.answer();
  expect(texts()).toEqual([]);
  expect(hasUnsavedWords("never")).toBe(false);
});

test("replacement words bring the same idea back, also when it was left before they were saved", async () => {
  const { calls, texts } = fakeIdeas();
  writeNew("again", "Garden");
  await calls[0]!.answer();
  writeNew("again", "");
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  writeNew("again", "Balcony");
  leaveNote("again");
  void writeNote("again", "project", "Balcony plants", null, true);
  for (let index = 1; index < 4; index += 1) {
    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(index));
    await calls[index]!.answer();
  }
  expect(calls.map(({ name }) => name)).toEqual(["save", "remove", "save", "restore"]);
  expect(texts()).toEqual(["Balcony plants"]);
});

test("a reopened idea may be emptied", async () => {
  const { calls, texts } = fakeIdeas();
  writeNew("reopened", "Garden");
  await calls[0]!.answer();
  leaveNote("reopened");
  void writeNote("reopened", "project", "", null, true);
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  await calls[1]!.answer();
  leaveNote("reopened");
  expect(texts()).toEqual([""]);
  expect(calls).toHaveLength(2);
});

test("an idea that was never saved is still new when it is opened again", async () => {
  const { calls, texts } = fakeIdeas();
  writeNew("unsaved", "Garden");
  await calls[0]!.answer(false);
  leaveNote("unsaved");
  writeNew("unsaved", "");
  await vi.waitFor(() => expect(calls.map(({ name }) => name)).toEqual(["save", "remove"]));
  await calls[1]!.answer();
  leaveNote("unsaved");
  expect(texts()).toEqual([]);
});

test("a retry never discards a saved idea that was emptied later", async () => {
  const { calls, texts } = fakeIdeas();
  writeNew("emptied", "Garden");
  await calls[0]!.answer();
  leaveNote("emptied");
  void writeNote("emptied", "project", "", null, true);
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  await calls[1]!.answer(false);
  const retry = ensureSaved("emptied");
  await vi.waitFor(() => expect(calls).toHaveLength(3));
  await calls[2]!.answer();
  expect(await retry).toBe(true);
  expect(calls.map(({ name }) => name)).toEqual(["save", "save", "save"]);
  expect(texts()).toEqual([""]);
});
