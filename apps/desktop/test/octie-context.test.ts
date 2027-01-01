import { expect, test, vi } from "vitest";
import { parseCommand, type OctaveBridge } from "@octave/contracts";
import { templateContext } from "../src/renderer/octie-context.ts";
import { applyReply, decide, start } from "../src/renderer/octie-draft.ts";

const model = { backendId: "sample", modelId: "brief", thinkingId: null };
const parse = (text: string) => parseCommand({ type: "octie.ask", text, selection: model });
const getHistory = vi.fn<OctaveBridge["getHistory"]>();

test.each([99999, 100000, 100001])("checks escaped %i character payload before dispatch", async length => {
  const session = start(model);
  const ask = templateContext();
  const sent: string[] = [];
  const bridge = { getHistory, async askOctie(text: string) {
    parse(text);
    sent.push(text);
    return '{"notes":"Earlier decisions"}';
  } };
  const request = 'Use "quotes"\n\\🌱';
  await ask(bridge, session, model, request);
  const first = sent.pop()!;
  const padding = "x".repeat(length - first.length);
  session.messages[0]!.text += padding;
  const raw = first.replace("do?", "do?" + padding);
  expect(raw.length).toBe(length);
  if (length > 100000) expect(() => parse(raw)).toThrow();
  else expect(parse(raw)).toMatchObject({ text: raw });
  await ask(bridge, session, model, request);
  if (length <= 100000) expect(sent).toEqual([raw]);
  else expect(sent.length).toBeGreaterThan(1);
  expect(JSON.parse(sent.at(-1)!).request).toBe(request);
  expect(getHistory).not.toHaveBeenCalled();
});

test("combines individually valid histories and keeps the latest correction verbatim", async () => {
  const session = start(model);
  const ask = templateContext("garden");
  const getHistory = vi.fn(async () => ({
    status: "loaded", page: { entries: [{ role: "user", text: "x".repeat(61000) }], older: null },
  })) as unknown as OctaveBridge["getHistory"];
  const sent: string[] = [];
  const bridge = { getHistory, async askOctie(text: string) {
    parse(text);
    sent.push(text);
    return '{"notes":"Report only garden notes"}';
  } };
  await ask(bridge, session, model, "Start");
  expect(sent).toHaveLength(1);
  session.messages.push({ user: true, text: "y".repeat(54000) }, { user: true, text: "Only on weekends" });
  session.target = "instructions";
  await ask(bridge, session, model, "Apply the correction");
  const count = sent.length;
  expect(count).toBeGreaterThan(2);
  expect(JSON.parse(sent.at(-1)!).conversation.at(-1)).toEqual(["user", "Only on weekends"]);
  await ask(bridge, session, model, "Keep that schedule");
  expect(getHistory).toHaveBeenCalledOnce();
  expect(sent).toHaveLength(count + 1);
  session.draft.instructions = "\\".repeat(50000);
  await expect(ask(bridge, session, model, "Update")).rejects.toThrow("Shorten");
  expect(sent).toHaveLength(count + 1);
});

test.each(["Use the source session alone.", "Make a report"])("long source and refinement with %s", async request => {
  const source = ["Latest", "Weekly digest", "Only herbs"].map(text => text + "\n" + '"'.repeat(36000));
  const original = [...source];
  const loads: number[] = [];
  let fail = true;
  const getHistory = (async (_: string, before: number | null) => {
    const index = before ?? 0;
    loads.push(index);
    if (fail && index === 1) return { status: "unavailable" };
    return { status: "loaded", page: { entries: [{ role: "user", text: source[index] }], older: index === 2 ? null : index + 1 } };
  }) as OctaveBridge["getHistory"];
  const sent: string[] = [];
  let failed = false;
  const bridge = { getHistory, async askOctie(text: string) {
    parse(text);
    const { historyPage } = JSON.parse(text);
    if (historyPage && sent.length === 1 && !failed) {
      failed = true;
      throw new Error("Offline");
    }
    sent.push(text);
    if (historyPage) return JSON.stringify({ notes: historyPage.match(/Only herbs|Weekly digest|Latest/g)?.join() || "Filler" });
    return JSON.stringify({ reply: "Ready", changes: { name: "Scout", instructions: "Daily herbs" } });
  } };
  const ask = templateContext("garden");
  const session = start(model, undefined, "garden");
  const initial = structuredClone(session);
  await expect(ask(bridge, session, model, request)).rejects.toThrow("source discussion");
  fail = false;
  await expect(ask(bridge, session, model, request)).rejects.toThrow("Offline");
  expect(session).toEqual(initial);
  await ask(bridge, session, model, request);
  expect(sent.filter(text => text.includes("Only herbs") && JSON.parse(text).historyPage)).toHaveLength(1);
  expect(JSON.parse(sent.at(-1)!).source).toMatch(/Only herbs.*Weekly digest/s);
  const calls = sent.length;
  session.messages.push({ user: true, text: "z".repeat(52000) }, { user: true, text: "Actually daily" });
  session.target = "instructions";
  session.draft.instructions = "Hand edit";
  session.manual.instructions = true;
  const reply = await ask(bridge, session, model, "Use that correction");
  expect(sent.length).toBe(calls + 1);
  expect(sent.at(-1)).toContain("Actually daily");
  expect(JSON.parse(sent.at(-1)!)).toMatchObject({ target: "instructions", request: "Use that correction" });
  const next = applyReply(session, session, reply);
  expect(next.draft).toMatchObject({ name: "", instructions: "Hand edit" });
  expect(decide(next, next.messages.at(-1)!.changes![0]!, "accept").draft.instructions).toBe("Daily herbs");
  expect(loads).toEqual([0,1,1,2]);
  expect(source).toEqual(original);
});
