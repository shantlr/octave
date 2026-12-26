import { runIdFor } from "../../packages/core/src/ids.ts";
import type { MemoryPort } from "../../packages/core/src/memory/contract.ts";
import { fixtureIds } from "../../packages/core/src/scenarios.ts";
import type { Store } from "../../packages/core/src/store.ts";
import { FakeMemory } from "../../packages/core/test/memory/fake-memory.ts";

/** Knowledge for the sample workspace. Loaded into the core process of a test profile, and never part of a build. */
export default function createMemory(store: Store): MemoryPort {
  const memory = new FakeMemory({
    deliversAtOnce: true,
    projectsOf: (discussionId) => {
      const { homeProjectId, linkedProjectIds } = store.findDiscussion(discussionId)!;
      return [homeProjectId, ...linkedProjectIds];
    },
  });
  const inOctave = { kind: "project", projectId: fixtureIds.octave } as const;
  const inOes = { kind: "project", projectId: fixtureIds.oes } as const;
  memory.put({ id: "history", scope: inOctave, topic: "History", kind: "preference", text: "Keep History reachable, below the main navigation." });
  memory.put({ id: "order", scope: inOctave, topic: "Discussion order", text: "Discussions keep a stable order." });
  memory.put({ id: "activity", scope: inOctave, topic: "Discussion order", kind: "proposal", text: "Sort discussions by activity." });
  memory.put({ id: "panel", scope: inOctave, topic: "Blocked work", kind: "proposal", state: "abandoned", text: "Show a panel called Needs you." });
  memory.put({ id: "blocked", scope: inOctave, topic: "Blocked work", kind: "problem", text: "Nobody sees which agents wait for an answer." });
  memory.put({ id: "keys", scope: { kind: "personal" }, topic: "Keyboard", kind: "preference", text: "Cmd+Enter submits, Enter adds a line." });
  memory.put({ id: "compat", scope: { kind: "shared", projectIds: [fixtureIds.octave, "project-reginald"] }, topic: "Bookings API", text: "A booking without a passenger type stays valid." }, { excerpt: "PRIVATE words from Reginald", entryId: null, discussionIds: [] });
  memory.put({ id: "adult", scope: inOes, topic: "Passenger types", text: "A missing passenger type counts as an adult." }, { excerpt: "Some fares depend on the passenger type.", entryId: `${runIdFor(fixtureIds.checkoutSubmission)}-request` });
  return memory;
}
