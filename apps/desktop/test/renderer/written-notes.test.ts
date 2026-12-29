import { afterEach, expect, test, vi } from "vitest";
import { ensureSaved, hasUnsavedWords, writeNote } from "../../src/renderer/ideas/written-notes.ts";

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
