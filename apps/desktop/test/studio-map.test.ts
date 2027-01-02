import type { DesignRevision, DesignsSnapshot, FlowStep, PageOutline, PlannedScreen, ScreenAbout } from "@octave/contracts";
import { expect, test } from "vitest";
import { currentHandoff } from "../src/renderer/handoff/current.ts";
import { mockupsOfDiscussion, mockupsOfOutcome } from "../src/renderer/handoff/mockups.ts";
import { boundsOf, footOf, isGrouped, layoutMap, placeLink, thumbsOf } from "../src/renderer/studio/map/map-layout.ts";
import { mapOf, versionsOf } from "../src/renderer/studio/map/map-model.ts";
import { firstQuestion, inReviewOrder, pointsOf, replyLines, reviewItems, reviewLabel, summaryOf, withNewer } from "../src/renderer/studio/map/review-items.ts";
import { designsOf } from "../src/renderer/studio/studio-state.ts";

interface Page {
  path: string;
  flows?: (Partial<FlowStep> & { name: string; order: number })[];
  parent?: string;
  about?: ScreenAbout;
  isSetAside?: true;
  /** Whether the person saw it as it is now, as it was, or never. */
  seen?: "now" | "earlier";
  named?: DesignRevision["named"];
}
const flow = (step: Partial<FlowStep> & { name: string; order: number }): FlowStep => ({ action: "", change: "", ...step });

/** What core would send for these files. */
function discussion(pages: Page[], planned: Omit<PlannedScreen, "title">[] = [], more: Partial<DesignsSnapshot> = {}) {
  const lines = [...new Set(pages.map(({ path }) => path.split("/")[0]!))];
  const revisions = pages.map(({ path, flows, parent, about, isSetAside, named }, index): DesignRevision => {
    const [line, version] = path.split("/") as [string, string];
    return { id: path, directionId: line, discussionId: "d", number: Number(version.slice(1)), parentId: parent ?? null, title: line, source: { kind: "paste" }, createdAt: `${2000 + index}`, studio: { path, digest: `${path} now` }, ...(flows && { flows: flows.map(flow) }), ...(about && { about }), ...(isSetAside && { isSetAside }), ...(named && { named }) };
  });
  const snapshot: DesignsSnapshot = {
    directions: lines.map((id, position) => ({ id, discussionId: "d", position })), revisions, approvals: [], paneWidth: 620,
    reviewed: pages.flatMap(({ path, seen }) => (seen ? [{ revisionId: path, directionId: path.split("/")[0]!, number: Number(path.split("/v")[1]), digest: `${path} ${seen}`, title: path }] : [])),
    maps: { d: { planned: planned.map((screen) => ({ title: screen.id, ...screen })) } }, answered: [], ...more,
  };
  const designs = designsOf(snapshot, "d");
  return { designs, snapshot, model: mapOf(designs) };
}
const names = (ids: readonly string[]) => ids.map((id) => id.replace("planned:", "~"));
const linksOf = ({ model }: ReturnType<typeof discussion>) => model.links.map(({ from, to, kind }) => `${names([from])[0]} ${kind} ${names([to])[0]}`);

const shop = () => discussion([
  { path: "cart/v1", flows: [{ name: "Buy", order: 1, action: "Pay" }, { name: "Give", order: 1, action: "Wrap" }] },
  { path: "pay/v1", flows: [{ name: "Buy", order: 2, action: "Confirm" }] },
  { path: "receipt/v1", flows: [{ name: "Buy", order: 3 }, { name: "Give", order: 3 }] },
  { path: "wrap/v1", flows: [{ name: "Give", order: 2, action: "Send" }] },
], [{ id: "declined", flows: [flow({ name: "Buy", order: 4, after: "pay", via: "Card declined" })] }]);

test("a shared screen is there once, a branch hangs where it leaves, and a flow that joins another names the screen", () => {
  const { model } = shop();
  expect(names(model.screens.map(({ id }) => id)).sort()).toEqual(["cart", "pay", "receipt", "wrap", "~declined"]);
  expect(linksOf(shop())).toEqual(["cart right pay", "pay right receipt", "pay down ~declined", "cart into wrap"]);
  expect(model.joins.get("wrap")).toEqual([{ to: "receipt", flow: "Give" }]);
  expect(model.flowsOf.get("receipt")).toEqual(["Buy", "Give"]);
  expect(model.links.find(({ kind }) => kind === "down")!.text).toBe("Card declined");
});

test("a planned screen goes once its page exists, and old discussions without flows still have a map", () => {
  const { model } = discussion([{ path: "cart/v1", flows: [{ name: "Buy", order: 1 }] }, { path: "receipt/v1", flows: [{ name: "Buy", order: 2 }] }], [{ id: "receipt", flows: [flow({ name: "Buy", order: 2 })] }]);
  expect(model.screens.map(({ id }) => id)).toEqual(["cart", "receipt"]);
  const loose = discussion([{ path: "a/v1" }, { path: "b/v1" }]);
  expect([loose.model.screens.length, loose.model.links]).toEqual([2, []]);
});

test("variants share a screen, and what was set aside leaves it", () => {
  const { model } = discussion([{ path: "a/v1" }, { path: "b/v1", parent: "a/v1" }, { path: "c/v1", parent: "a/v1", isSetAside: true }]);
  const [screen] = model.screens;
  expect([model.screens.length, versionsOf(screen!).map(({ id }) => id), screen!.aside.map(({ id }) => id)]).toEqual([1, ["a/v1", "b/v1"], ["c/v1"]]);
});

const crowded = () => discussion([
  ...Array.from({ length: 5 }, (_, index) => ({ path: `s${index}/v1`, about: { purpose: "A purpose that takes a few words to say what someone does there." }, flows: [{ name: "One", order: index + 1, action: "Continue with everything" }] })),
  ...["x", "y"].map((id) => ({ path: `s2${id}/v1`, parent: "s2/v1" })),
  ...Array.from({ length: 6 }, (_, index) => ({ path: `s1-${index}/v1`, parent: "s1/v1", isSetAside: true as const })),
  { path: "phone/v1", about: { device: "phone" as const }, flows: [{ name: "One", order: 6 }, { name: "Two", order: 1, action: "Open" }] },
  { path: "end/v1", flows: [{ name: "Two", order: 2 }] },
], [{ id: "failed", purpose: "Try it again.", flows: [flow({ name: "One", order: 7, after: "s2", via: "It failed" })] }, { id: "later", flows: [flow({ name: "One", order: 8, after: "s2", via: "Not now" })] }]);

test.each([0.02, 0.05, 0.08, 0.12, 0.2, 0.35, 0.6, 0.75, 1, 1.6, 2])("no screens overlap at the scale %d, also with all of the set-aside ones open", (scale) => {
  const { model } = crowded();
  for (const opened of [new Set<string>(), new Set(model.screens.map(({ id }) => id))]) {
    const options = { opened };
    const layout = layoutMap(model, options, scale);
    const boxes = model.screens.map((screen) => ({ id: screen.id, ...boundsOf(options, layout.at, [screen]) }));
    for (const [index, one] of boxes.entries()) for (const other of boxes.slice(index + 1)) {
      const isApart = one.x + one.width <= other.x || other.x + other.width <= one.x || one.y + one.height <= other.y || other.y + other.height <= one.y;
      expect(isApart, `${one.id} and ${other.id}`).toBe(true);
    }
    // The name of an arrow has its own space between the columns.
    for (const link of model.links.filter(({ kind }) => kind === "right")) expect(placeLink(link, model, layout).width).toBeGreaterThanOrEqual(200);
  }
});

test("six that were set aside show three and a count, never wider than their screen", () => {
  const { model } = crowded();
  const screen = model.find("s1")!;
  const { shown, more, at, moreAt } = thumbsOf(screen, false);
  expect([shown, more]).toEqual([3, 3]);
  expect(at(2).x).toBeLessThan(moreAt.x);
  expect(moreAt.x).toBeLessThan(screen.size.width);
  expect(thumbsOf(screen, true).shown).toBe(6);
  expect(at(0).y).toBeGreaterThanOrEqual(footOf(screen));
  expect(isGrouped(model.find("s2")!)).toBe(true);
});

const question = { text: "Which?", options: ["Yes", "No"], preferred: "Yes" };

test("a review has one stop for each screen, and nothing that was seen", () => {
  const { designs, model } = discussion([
    { path: "seen/v1", seen: "now" },
    { path: "edited/v1", seen: "earlier" },
    { path: "new/v1" },
    { path: "other/v1", parent: "new/v1" },
    { path: "asks/v1", seen: "now", about: { review: { changes: [], ideas: [], question } } },
  ], [{ id: "planned", flows: [flow({ name: "Buy", order: 1 })], question: { ...question, text: "And here?" } }]);
  const items = reviewItems(model, designs, {});
  expect(new Set(items.map(({ screenId }) => screenId))).toEqual(new Set(["edited", "new", "asks", "planned:planned"]));
  const edited = items.find(({ screenId }) => screenId === "edited")!;
  expect(edited.fresh[0]!.before).toEqual({ revisionId: "edited/v1", digest: "edited/v1 earlier" });
  const fresh = items.find(({ screenId }) => screenId === "new")!;
  expect([fresh.fresh.length, fresh.isChoice, fresh.fresh[0]!.before]).toEqual([2, true, undefined]);
  expect(reviewLabel(items)).toBe("Show me what changed · 4 screens");
  expect(summaryOf(fresh, 2, undefined)).toBe("New · 2 versions to choose from");
  expect(summaryOf(fresh, 2, undefined, true)).toBe("Answered · New · 2 versions to choose from");
  expect(inReviewOrder(items, new Set(["asks"])).at(-1)!.screenId).toBe("asks");
  // What only changed is no question. A choice between versions is one, and so is one that was left open.
  const only = (id: string) => firstQuestion(items.filter(({ screenId }) => screenId === id), new Set(["asks"]))?.screenId;
  expect([only("edited"), only("new"), only("asks")]).toEqual([undefined, "new", "asks"]);
  expect(reviewLabel([])).toBe("Nothing new");

  const answers = { "Which?": { screenId: "asks", screen: "asks", option: "No" } };
  expect(reviewItems(model, designs, { answers }).some(({ screenId }) => screenId === "asks")).toBe(false);
});

test("approving one of several versions answers which one goes on", () => {
  const { designs, model } = discussion([{ path: "a/v1", seen: "now" }, { path: "b/v1", parent: "a/v1", seen: "now" }], [], { approvals: [{ id: "x", discussionId: "d", revisionId: "b/v1", afterRunId: null, createdAt: "" }] });
  expect(reviewItems(model, designs, {})).toEqual([]);
});

test("a new version is compared with the newest one that was seen", () => {
  const { designs, model } = discussion([{ path: "a/v1", seen: "now" }, { path: "a/v2", parent: "a/v1" }, { path: "a/v3", parent: "a/v2" }]);
  const [item] = reviewItems(model, designs, {});
  expect(item!.fresh.map(({ page, before }) => [page.revisionId, before?.revisionId])).toEqual([["a/v3", "a/v1"]]);
});

test("a stop stays as it is when it was reviewed on the way, and a newer page takes its place", () => {
  const version = (digest: string) => ({ page: { revisionId: "a", digest }, named: [] });
  expect(withNewer([version("1")], [])).toEqual([version("1")]);
  expect(withNewer([version("1")], [version("2")])).toEqual([version("2")]);
});

const outline = (words: string): PageOutline => [
  { kind: "region", role: "Part", name: "Schedule", state: "", look: { colors: "", text: "", spacing: "", edges: "" }, selector: "#s", box: { x: 0, y: 0, width: 9, height: 9 }, inside: null },
  { kind: "text", role: "Text", name: words, state: "", look: { colors: "", text: "", spacing: "", edges: "" }, selector: "#s p", box: { x: 0, y: 0, width: 9, height: 9 }, inside: 0 },
];

test("changes of several replies are one set, and what was changed back is none", () => {
  const named = [{ run: "1", changes: [{ part: "Schedule", text: "A week" }] }, { run: "2", changes: [{ part: "Nowhere", text: "Something else" }, { part: "Schedule", text: "A month" }] }];
  const fresh = { page: { revisionId: "a", digest: "2" }, named };
  expect(pointsOf(fresh, outline("Daily"), outline("Monthly")).told.map(({ number, text, place }) => [number, text, place?.selector])).toEqual([[1, "A week", "#s"], [2, "Something else", undefined], [3, "A month", "#s"]]);
  expect(pointsOf(fresh, outline("Daily"), outline("Daily"))).toMatchObject({ told: [{ text: "Something else" }], untold: [] });
  // Nobody can tell without the earlier page.
  expect(pointsOf(fresh, undefined, outline("Daily")).told).toHaveLength(3);
});

test("only what the person chose is in the reply", () => {
  const { designs, model } = discussion([{ path: "a/v1", about: { screen: "Start", review: { changes: [], ideas: ["Bolder"], question } } }, { path: "b/v1", parent: "a/v1" }, { path: "c/v1", parent: "a/v1" }], [{ id: "later", flows: [flow({ name: "Buy", order: 1 })] }]);
  expect(replyLines(model, designs, {})).toEqual([]);
  expect(replyLines(model, designs, { answers: { "Which?": { screenId: "a", screen: "Start", option: "No" } }, picks: { a: { screen: "Start", revisionId: "b/v1" } }, drafts: { "planned:later": "Later" } }).map(({ text }) => text)).toEqual([
    "Start: “Which?” No",
    "Start: go on with B1. A1 and C1 are set aside. This approves nothing yet.",
    "Design the planned screen “Later” next, in studio/later/v1.",
  ]);
});

const merge = (order: number, action = "") => [{ name: "Merge", order, action }];
const around = { role: "context" as const };
const conflict = (more: Partial<DesignsSnapshot> = {}) => discussion([
  { path: "notice/v1", flows: merge(1, "Ask"), about: { screen: "Conflict notice" } },
  { path: "session/v1", flows: merge(2, "Review"), about: around, seen: "now" },
  { path: "review/v1", flows: merge(3, "Merge"), about: around },
], [{ id: "final", role: "context", missing: "final/v1", flows: [flow({ name: "Merge", order: 4 })] }], more);

test("context screens are on the map and in its walk, and never in a review", () => {
  const { model, designs } = conflict();
  expect(model.screens.map(({ id, isContext }) => [id, isContext])).toEqual([["notice", false], ["session", true], ["review", true], ["planned:final", true]]);
  expect(linksOf(conflict())).toEqual(["notice right session", "session right review", "review right ~final"]);
  expect(model.walk()).toEqual(["notice", "session", "review", "planned:final"]);
  // Also one that nobody has counted as reviewed.
  expect(reviewItems(model, designs, {}).map(({ screenId }) => screenId)).toEqual(["notice"]);
  expect(model.inFolder("review")?.id).toBe("review");
  expect(model.inFolder("final")?.id).toBe("planned:final");
  expect(model.inFolder("nowhere")).toBeUndefined();
});

test("a walk visits a screen of two flows once, and one flow alone in its own order", () => {
  const { model } = shop();
  expect(names(model.walk())).toEqual(["cart", "pay", "receipt", "~declined", "wrap"]);
  expect(model.walk("Give")).toEqual(["cart", "wrap", "receipt"]);
});

test("Handoff reminds only of designs, also when a brief names or links a context screen", () => {
  const { designs } = conflict();
  const offer = (goal: string) => mockupsOfDiscussion(designs, { goal, openQuestions: "", acceptanceChecks: "" }, []).map(({ revision }) => revision.id);
  expect(offer("")).toEqual(["notice/v1"]);
  expect(offer("As in B1")).toEqual(["notice/v1"]);
  expect(mockupsOfOutcome(designs, ["notice", "session"]).map(({ revision }) => revision.id)).toEqual(["notice/v1"]);
  expect(mockupsOfOutcome(designs, ["session"])).toEqual([]);
  // The page from before a proposal is none of its versions.
  const proposed = discussion([{ path: "a/v1", about: around }, { path: "a/v2" }]).designs;
  expect(mockupsOfDiscussion(proposed, { goal: "Change A1", openQuestions: "", acceptanceChecks: "" }, []).map(({ revision }) => revision.id)).toEqual(["a/v2"]);
});

test("Handoff takes only designs, and names no action that leads to a context screen", () => {
  const approve = (...ids: string[]) => ({ approvals: ids.map((revisionId) => ({ id: `approve ${revisionId}`, discussionId: "d", revisionId, afterRunId: null, createdAt: "", ended: null })) });
  const artifactsOf = (pages: Page[], ...ids: string[]) => {
    const workspace = { designs: discussion(pages, [], approve(...ids)).snapshot, briefs: {}, briefWork: { drafts: [], revisions: [], updates: [] }, projects: [], decisions: [] } as unknown as Parameters<typeof currentHandoff>[0];
    return currentHandoff(workspace, { id: "d", title: "Merge", linkedProjectIds: [] } as unknown as Parameters<typeof currentHandoff>[1]).brief.artifacts.map(({ kind, label, revision }) => [kind, revision ?? label]);
  };
  const notice: Page = { path: "notice/v1", flows: merge(1, "Ask") };
  const session: Page = { path: "session/v1", flows: merge(2, "Review"), about: around };
  expect(artifactsOf([notice, session], "notice/v1")).toEqual([["design", "notice/v1"]]);
  const label = artifactsOf([notice, session, { path: "review/v1", flows: merge(3, "Merge") }, { path: "done/v1", flows: merge(4) }], "notice/v1").at(-1)![1]!;
  expect(label).toMatch(/^Merge → A1 · .* → Missing · .* — Merge · → Missing · /);
  expect(label).not.toMatch(/Ask|Review|session/);
});

test("pages from before a proposal are no alternative to it", () => {
  const { model, designs } = discussion([{ path: "a/v1", about: around, seen: "now" }, { path: "b/v1", parent: "a/v1" }]);
  const [screen] = model.screens;
  expect([screen!.isContext, versionsOf(screen!).map(({ id }) => id), screen!.aside]).toEqual([false, ["b/v1"], []]);
  // The review still shows what it was.
  expect(reviewItems(model, designs, {})).toMatchObject([{ isChoice: false, fresh: [{ page: { revisionId: "b/v1" }, before: { revisionId: "a/v1" } }] }]);
});

test("a retry names one page and keeps the rest", () => {
  const { model, designs } = conflict();
  const [line] = replyLines(model, designs, { drafts: { "planned:final": "Final merge" } });
  expect(line).toMatchObject({ label: "Retry Final merge" });
  expect(line!.text).toMatch(/only its page again, in studio\/final\/v1\..*role.*no other screen/);
});
