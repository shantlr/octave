import type { Idea } from "@octave/contracts";
import { afterEach, expect, test, vi } from "vitest";
import { firstView, nearestRow, type PageView } from "../../src/renderer/ideas/page-view.ts";
import { writeNote } from "../../src/renderer/ideas/written-notes.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

const place = { projectId: "garden" };
const position = { scrollTop: 300, rows: ["a"], first: 0, offset: 0, unfolded: [] };
const idea = (id: string, isRemoved = false): Idea => ({ id, projectId: "garden", text: id, sources: [], createdAt: "2026-01-01T00:00:00.000Z", isRemoved });
const ideas = (...notes: Idea[]) => ({ notes, links: [], suggestions: [], paneWidth: 300 });
const kept = (view: Partial<PageView> = {}): PageView => ({ place, tab: "inbox", search: "", openId: undefined, draftId: "draft", position, ...view });

/** A core that accepts everything, or nothing. */
async function type(id: string, text: string, isWorking = true) {
  const answer = async () => ({ status: isWorking ? "accepted" : "rejected" });
  vi.stubGlobal("window", { octave: { ideas: { save: answer, remove: answer, restore: answer } } });
  await writeNote(id, "garden", text, null, false, true);
  await Promise.resolve();
}

test("the nearest remaining row takes the place of one that is gone", () => {
  const rows = ["a", "b", "c", "d", "e"];
  expect(nearestRow({ rows, first: 2 }, new Set(rows))).toBe("c");
  expect(nearestRow({ rows, first: 2 }, new Set(["a", "b", "d"]))).toBe("d");
  expect(nearestRow({ rows, first: 2 }, new Set(["b", "e"]))).toBe("b");
  expect(nearestRow({ rows, first: 4 }, new Set(["a", "new"]))).toBe("a");
  expect(nearestRow({ rows, first: 2 }, new Set(["new"]))).toBeUndefined();
  expect(nearestRow({ rows: [], first: -1 }, new Set(["new"]))).toBeUndefined();
});

test("a first visit starts fresh, and an empty page opens a new idea", () => {
  expect(firstView(place, undefined, ideas(idea("a")))).toMatchObject({ tab: "inbox", search: "", openId: undefined });
  const empty = firstView(place, undefined, ideas());
  expect(empty.openId).toBe(empty.draftId);
  const returned = firstView(place, kept(), ideas(idea("a", true)));
  expect(returned.openId).toBe(returned.draftId);
  expect(firstView(place, kept({ tab: "explored" }), ideas())).toMatchObject({ tab: "explored", openId: undefined });
});

test("a note that was asked for wins once over the kept view", () => {
  const asked = { ...place, ideaId: "a" };
  const all = ideas(idea("a"), idea("b"));
  const view = kept({ tab: "explored", search: "b", openId: "b" });
  const first = firstView(asked, view, all);
  expect(first).toMatchObject({ tab: "inbox", search: "", openId: "a" });
  expect(first.position).toBeUndefined();
  expect(firstView(asked, { ...view, place: asked }, all)).toMatchObject({ tab: "explored", search: "b", openId: "b", position });
});

test("a new idea returns with its words, and never without", async () => {
  await type("unsaved", "Compost", false);
  expect(firstView(place, kept({ openId: "unsaved", draftId: "unsaved" }), ideas(idea("a")))).toMatchObject({ openId: "unsaved", draftId: "unsaved" });

  await type("saved", "Compost");
  const saved = firstView(place, kept({ openId: "saved", draftId: "saved" }), ideas(idea("saved")));
  expect(saved.openId).toBe("saved");
  expect(saved.draftId).not.toBe("saved");
  // Deleted meanwhile: its ID is no longer that of the new idea, so the page shows nothing for it.
  expect(firstView(place, kept({ openId: "saved", draftId: "saved" }), ideas(idea("a"), idea("saved", true))).draftId).not.toBe("saved");

  await type("cleared", "Compost");
  await type("cleared", " ");
  // The workspace has not heard of the discard yet.
  expect(firstView(place, kept({ openId: "cleared", draftId: "cleared" }), ideas(idea("cleared"))).openId).toBeUndefined();
});
