import type { Implementation } from "@octave/contracts";
import { expect, test } from "vitest";
import { relatedWork } from "../../src/renderer/ideas/ideas-state.ts";

const work = (planningDiscussionId: string | null, status?: "merging" | "merged" | "uncertain") =>
  ({ planningDiscussionId, completion: status ? { status } : null }) as Pick<Implementation, "planningDiscussionId" | "completion">;
const link = (ideaId: string, discussionId: string) => ({ ideaId, discussionId });

test("an idea counts its own discussions once, and only confirmed merges that were planned in them", () => {
  const related = relatedWork(
    [link("a", "one"), link("a", "two"), link("a", "one"), link("b", "two"), link("c", "three")],
    [work("one", "merged"), work("one", "merged"), work("one", "merging"), work("two", "uncertain"), work("two", "merged"), work("three"), work(null, "merged"), work("other", "merged")],
  );
  expect(Object.fromEntries(related)).toEqual({ a: { discussions: 2, merged: 3 }, b: { discussions: 1, merged: 1 }, c: { discussions: 1, merged: 0 } });
});
