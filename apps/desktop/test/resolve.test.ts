import { expect, it, vi } from "vitest";
import { checkBindings, resolve, type Layer } from "../src/renderer/ui/resolve.ts";

const press = { key: "D", repeat: false, editing: false };
const parent = { name: "workspace", bindings: [{ key: "d", run: vi.fn() }] };
const child = { name: "pane", bindings: [{ key: "d", run: vi.fn() }] };

it("runs exactly one action and restores the parent when the child leaves", () => {
  for (const layers of [[child, parent], [parent]]) {
    const result = resolve(layers, press);
    if (result.reason === "matched") result.binding.run();
    expect(child.bindings[0]!.run).toHaveBeenCalledTimes(1);
    expect(parent.bindings[0]!.run).toHaveBeenCalledTimes(2 - layers.length);
  }
});

it("requires permission at every overlay", () => {
  const closed: Layer = { name: "dialog", bindings: [], allow: [] };
  const open = { ...closed, allow: [press] };
  expect(resolve([closed, open, parent], press).reason).toBe("blocked");
  expect(resolve([open, closed, parent], press).reason).toBe("blocked");
  expect(resolve([open, open, parent], press).reason).toBe("matched");
  expect(resolve([open, parent], { ...press, shift: true }).reason).toBe("blocked");
});

it("keeps unavailable actions local and diagnoses duplicate chords", () => {
  const disabled = { ...child, bindings: [{ ...child.bindings[0]!, disabled: true }] };
  expect(resolve([disabled, parent], press).reason).toBe("disabled");
  expect(resolve([child, parent], { ...press, editing: true }).reason).toBe("editing");
  expect(resolve([child, parent], { ...press, repeat: true }).reason).toBe("repeat");
  expect(resolve([{ ...child, bindings: [] }, parent], press).layer).toBe(parent);
  expect(() => checkBindings({ ...child, bindings: [...child.bindings, ...parent.bindings] })).toThrow(/Duplicate/);
});

it("allows intentional editing and repeat without changing modifier matching", () => {
  const layer = { ...child, bindings: [{ ...child.bindings[0]!, mod: true, repeat: true, editing: true }] };
  expect(resolve([layer, parent], { ...press, repeat: true, editing: true, mod: true }).layer).toBe(layer);
  expect(resolve([layer, parent], press).layer).toBe(parent);
  expect(resolve([layer, parent], { ...press, shift: true }).reason).toBe("unmatched");
});
