import { emptyBrief, type DesignRevision, type DesignsSnapshot, type FlowStep } from "@octave/contracts";
import { expect, test } from "vitest";
import { mentionedDesigns, designsToOffer, noticeTitle, summaryOf } from "../src/renderer/handoff/mockups.ts";
import { nextCamera, panBy, zoomAt, type CanvasMemory, type Rect } from "../src/renderer/studio/canvas-layout.ts";
import { historyKey, historyOf, layoutFlows, stepKey, type PlacedStep } from "../src/renderer/studio/flow-layout.ts";
import { relationOf, sharedText } from "../src/renderer/studio/flow-words.ts";
import { designsOf } from "../src/renderer/studio/studio-state.ts";

const step = (name: string, order: number, action = "", change = ""): FlowStep => ({ name, order, action, change });
const page = (id: string, change: Partial<DesignRevision> = {}): DesignRevision => ({ id, directionId: id.replace(/\d+$/, ""), discussionId: "d", number: Number(/\d+$/.exec(id)![0]), parentId: null, title: `Page ${id}`, source: { kind: "paste" }, createdAt: "", ...change });
const snapshot = (revisions: DesignRevision[], approved: string[] = []): DesignsSnapshot => ({
  directions: [...new Set(revisions.map(({ directionId }) => directionId))].map((id) => ({ id, discussionId: "d", position: id.charCodeAt(0) - 65 })),
  revisions,
  approvals: approved.map((revisionId) => ({ id: `approval-${revisionId}`, discussionId: "d", revisionId, afterRunId: null, createdAt: "" })),
  paneWidth: 620,
});
/** B is in both flows. A has an earlier revision and an alternative. */
const journeys = (approved: string[] = []) =>
  designsOf(
    snapshot(
      [
        page("A1", { flows: [step("Read", 1, "Open", "The message opens.")] }),
        page("A2", { parentId: "A1", flows: [step("Read", 1, "Open", "The message opens.")] }),
        page("B1", { flows: [step("Read", 2, "Reply", "An answer starts."), step("File", 1, "Archive", "It moves to the archive.")] }),
        page("C1", { flows: [step("Read", 3)] }),
        page("D1", { parentId: "A2" }),
        page("E1", { flows: [step("File", 2)] }),
      ],
      approved,
    ),
    "d",
  );
const closed: ReadonlySet<string> = new Set();
const right = ({ x, width }: Rect) => x + width;
const bottom = ({ y, height }: Rect) => y + height;
const overlaps = (a: Rect, b: Rect) => a.x < right(b) && b.x < right(a) && a.y < bottom(b) && b.y < bottom(a);

test("each arrow of a horizontal flow runs from one card to the next, at the height of both pictures", () => {
  const { flows } = layoutFlows(journeys().flows, { horizontal: true, open: closed });
  expect(flows.map(({ name, steps }) => [name, steps.map(({ revision, number }) => `${number} ${revision.id}`)])).toEqual([["Read", ["1 A2", "2 B1", "3 C1"]], ["File", ["1 B1", "2 E1"]]]);
  for (const { steps } of flows) {
    steps.forEach(({ card, link }, index) => {
      const next = steps[index + 1];
      if (!next) return expect(link).toBeUndefined();
      expect([link!.x, right(link!)]).toEqual([right(card), next.card.x]);
      const middle = link!.y + link!.height / 2;
      for (const { y } of [card, next.card]) expect([middle > y, middle < y + 182]).toEqual([true, true]);
    });
  }
  // The shared screen goes on differently in each flow.
  expect(flows.map(({ steps }) => steps.find(({ revision }) => revision.id === "B1")!.step.action)).toEqual(["Reply", "Archive"]);
});

test("in a vertical flow, each arrow runs down from one step to the next, below an open history", () => {
  const designs = journeys();
  for (const open of [closed, new Set([stepKey("Read", "A")])]) {
    const [read] = layoutFlows(designs.flows, { horizontal: false, open }).flows;
    const [first, second] = read!.steps as [PlacedStep, PlacedStep];
    const above = first.history?.entries.at(-1)!.card ?? first.card;
    expect(first.link!.y - bottom(above)).toBe(first.history ? 31 : 0);
    expect(bottom(first.link!)).toBe(second.heading.y);
    expect(new Set(read!.steps.map(({ card }) => card.x)).size).toBe(1);
  }
});

test("a history opens beneath its step, and nothing beside or above it moves", () => {
  const designs = journeys();
  const key = stepKey("Read", "A");
  for (const horizontal of [true, false]) {
    const [before, after] = [closed, new Set([key])].map((open) => layoutFlows(designs.flows, { horizontal, open })) as [ReturnType<typeof layoutFlows>, ReturnType<typeof layoutFlows>];
    const cards = [...after.cards.values()];
    expect(cards.some((card, index) => cards.slice(index + 1).some((other) => overlaps(card, other)))).toBe(false);
    expect(after.cards.get(key)).toEqual(before.cards.get(key));
    if (horizontal) expect(after.flows[0]!.steps.map(({ card }) => card)).toEqual(before.flows[0]!.steps.map(({ card }) => card));
    expect(after.flows[1]!.head.y).toBeGreaterThan(before.flows[1]!.head.y);
    expect(after.flows[0]!.steps[0]!.history!.entries.map(({ revision }) => revision.id)).toEqual(["D1", "A2", "A1"]);
    expect(after.size.height).toBeGreaterThanOrEqual(Math.max(...cards.map(bottom)));
  }
});

test("the history says where each design came from, and a choice does not lose the others", () => {
  const designs = journeys();
  const words = Object.fromEntries(historyOf(designs.flows[0]!.steps[0]!).map((revision) => [revision.id, relationOf(designs, revision)]));
  expect(words).toEqual({ D1: "Alternative from A2", A2: "Revision of A1", A1: "Earlier revision of A2" });
  expect([1, 2, 3].map(sharedText)).toEqual([undefined, "In both flows", "In 3 flows"]);
});

test("cards, headings and arrows keep their places to each other under every camera", () => {
  const layout = layoutFlows(journeys().flows, { horizontal: true, open: new Set([stepKey("Read", "A")]) });
  const pane = { width: 1000, height: 700 };
  let camera = nextCamera(undefined, layout, pane);
  camera = zoomAt(panBy(camera, -130, 45, layout, pane), 0.6, { x: 300, y: 200 }, layout, pane);
  const onScreen = (x: number) => x * camera.scale + camera.x;
  const [first, second] = layout.flows[0]!.steps as [PlacedStep, PlacedStep];
  expect([onScreen(first.link!.x), onScreen(right(first.link!))]).toEqual([onScreen(right(first.card)), onScreen(second.card.x)]);
});

test("an opened history leaves the camera alone, and another flow or direction starts anew", () => {
  const designs = journeys();
  const pane = { width: 1000, height: 400 };
  const layout = (open: ReadonlySet<string>, focus?: string, horizontal = true) => layoutFlows(designs.flows, { horizontal, open, focus });
  const before = layout(closed);
  // In the middle of the pane stands the second flow, which moves down.
  const seen: CanvasMemory = { camera: { x: 20, y: -380, scale: 1, fit: null, isGliding: false }, pane, layout: before };
  const opened = nextCamera(seen, layout(new Set([stepKey("Read", "A")])), pane);
  expect([opened.x, opened.y, opened.scale]).toEqual([20, -380, 1]);
  expect(nextCamera(seen, layout(closed), pane)).toMatchObject(seen.camera);
  for (const other of [layout(closed, "File"), layout(closed, undefined, false)]) expect(nextCamera(seen, other, pane).fit).toBe("start");
  expect(layout(closed, "File").flows.map(({ name }) => name)).toEqual(["File"]);
});

test("a shared design has a place in every flow", () => {
  const { cards } = layoutFlows(journeys().flows, { horizontal: true, open: closed });
  expect([cards.has(stepKey("Read", "B")), cards.has(stepKey("File", "B")), cards.has(historyKey("Read", "A", "D1"))]).toEqual([true, true, false]);
});

test("the handoff reminds of the designs that the brief names, and otherwise of the screens", () => {
  const designs = journeys();
  const ids = (goal: string, more = {}, decisions: { text: string }[] = []) => mentionedDesigns(designs, { ...emptyBrief, goal, ...more }, decisions).map(({ id }) => id);
  expect(ids("Match A2 and B1.")).toEqual(["A2", "B1"]);
  expect(ids("Build it like “A2”, (D1).", { ruledOut: "C1 is too loud", parked: "E1 later" })).toEqual(["A2", "D1"]);
  expect(ids("Sizes AA2, A22, A2-B and x_A2 are no designs, and neither is a2.")).toEqual([]);
  expect(ids("Something", {}, [{ text: "Go with A1" }])).toEqual(["A1"]);
  const offer = designsToOffer(designs, { ...emptyBrief, goal: "Something" }, []);
  expect([offer.isMentioned, offer.revisions.map(({ id }) => id)]).toEqual([false, ["A2", "B1", "C1", "E1"]]);
});

test("the words say what is sent and what stays behind", () => {
  expect(noticeTitle({ included: [], missing: ["A1"], isMentioned: true })).toBe("A1 is mentioned in the brief but won’t be sent");
  expect(noticeTitle({ included: [], missing: ["A1", "B1"], isMentioned: true })).toBe("A1 and B1 are mentioned in the brief but won’t be sent");
  expect(noticeTitle({ included: [], missing: ["A1"], isMentioned: false })).toBe("A1 isn’t approved and won’t be sent");
  expect(noticeTitle({ included: [], missing: ["A1", "B1", "C1"], isMentioned: false })).toBe("None of the 3 mockups in Studio will be sent");
  expect(noticeTitle({ included: ["A1"], missing: [], isMentioned: true })).toBe("✓ A1 will be included");
  expect(noticeTitle({ included: ["A1"], missing: ["B1"], isMentioned: true })).toBe("✓ A1 will be included, but B1 won’t be sent");
  expect([0, 1, 2].map(summaryOf)).toEqual(["Brief only", "Brief + 1 mockup", "Brief + 2 mockups"]);
});
