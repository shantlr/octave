// @vitest-environment jsdom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ResizeHandle } from "../../src/renderer/resize-handle.tsx";

let frames: (() => void)[] = [];
let root: Root;
const host = document.createElement("div");

beforeEach(() => {
  frames = [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", (work: () => void) => frames.push(work));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => (frames[id - 1] = () => {}));
  HTMLElement.prototype.setPointerCapture = () => {};
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

/** The handle starts at `left`, one pixel wide unless told otherwise. */
async function show({ side = "left", reset, room, left = 240, size = 1 }: { side?: "left" | "right" | "below"; reset?: number; room?: () => number; left?: number; size?: number } = {}) {
  const renders = { owner: 0 };
  const save = vi.fn(async () => {});
  function Owner() {
    const width = useRef(240);
    const pane = useRef<HTMLDivElement>(null);
    renders.owner += 1;
    return (
      <>
        <div ref={pane} className="pane" style={{ width: width.current }} />
        <ResizeHandle label="Resize" width={width} pane={pane} limits={{ min: 200, max: 400 }} side={side} save={save} {...(reset !== undefined && { reset })} {...(room && { room })} />
      </>
    );
  }
  await act(async () => root.render(<Owner />));
  const handle = host.querySelector<HTMLElement>("[role=separator]")!;
  handle.getBoundingClientRect = () => new DOMRect(left, 0, size, 500);
  const pointer = (type: string, clientX: number, options: MouseEventInit = {}) =>
    act(async () => void handle.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX, ...options }), { pointerId: 1 })));
  const press = (key: string, options: KeyboardEventInit = {}) => act(async () => void handle.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options })));
  const paint = () => act(async () => frames.splice(0).forEach((work) => work()));
  const widths = () => [host.querySelector<HTMLElement>(".pane")!.style.width, handle.getAttribute("aria-valuenow")];
  return { renders, save, handle, pointer, press, paint, widths };
}

test("a drag changes the pane once a frame and never renders its owner", async () => {
  const { renders, save, pointer, paint, widths } = await show();
  await pointer("pointerdown", 240);
  for (const x of [250, 260, 270]) await pointer("pointermove", x);
  expect(frames).toHaveLength(1);
  expect(widths()).toEqual(["240px", "240"]);
  await paint();
  expect(widths()).toEqual(["270px", "270"]);
  await pointer("pointermove", 9999);
  await paint();
  expect(widths()).toEqual(["400px", "400"]);
  // Back from beyond the limit, it follows the pointer from where it was grabbed.
  await pointer("pointermove", 230);
  await paint();
  expect(widths()).toEqual(["230px", "230"]);
  expect(save).not.toHaveBeenCalled();
  await pointer("lostpointercapture", 230);
  expect(save.mock.calls).toEqual([[230]]);
  await pointer("pointermove", 300);
  await paint();
  expect(widths()).toEqual(["230px", "230"]);
  expect(renders.owner).toBe(1);
});

test("a release before the next frame shows and saves the last move", async () => {
  const { save, pointer, paint, widths } = await show({ side: "right", left: 500 });
  await pointer("pointerdown", 500);
  await pointer("pointermove", 460);
  await pointer("lostpointercapture", 460);
  expect(widths()).toEqual(["280px", "280"]);
  expect(save.mock.calls).toEqual([[280]]);
  await paint();
  expect(widths()).toEqual(["280px", "280"]);
});

test("only the main button drags, and a handle that goes away leaves nothing behind", async () => {
  const { pointer, paint, widths } = await show();
  await pointer("pointerdown", 240, { button: 2 });
  await pointer("pointermove", 300);
  expect(frames).toHaveLength(0);
  expect(widths()).toEqual(["240px", "240"]);
  await pointer("pointerdown", 240);
  await pointer("pointermove", 300);
  await act(async () => root.render(null));
  await paint();
});

test("keys save each step, start from the room there is, and leave shortcuts alone", async () => {
  const { save, press, widths } = await show({ side: "right", room: () => 230 });
  await press("ArrowLeft");
  expect(widths()).toEqual(["230px", "230"]);
  await press("ArrowRight");
  expect(widths()).toEqual(["214px", "214"]);
  await press("ArrowRight", { metaKey: true });
  await press("Home");
  expect(save.mock.calls).toEqual([[230], [214]]);
});

test("with a width to go back to, Home, End, Enter and a double-click work", async () => {
  const { handle, press, widths } = await show({ reset: 260 });
  await press("End");
  expect(widths()[0]).toBe("400px");
  await press("Enter");
  expect(widths()[0]).toBe("260px");
  await press("Home");
  expect(widths()[0]).toBe("200px");
  await act(async () => void handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
  expect(widths()).toEqual(["260px", "260"]);
});

test("a line comes to the pointer that took it from beside it, and a wide handle keeps its distance", async () => {
  const line = await show();
  await line.pointer("pointerdown", 243);
  await line.pointer("pointermove", 253);
  await line.pointer("lostpointercapture", 253);
  expect(line.widths()).toEqual(["253px", "253"]);
  await act(async () => root.render(null));
  const wide = await show({ left: 234, size: 12 });
  await wide.pointer("pointerdown", 243);
  await wide.pointer("pointermove", 253);
  await wide.pointer("lostpointercapture", 253);
  expect(wide.widths()).toEqual(["250px", "250"]);
});

test("a pane below follows the pointer and the keys up and down", async () => {
  const { handle, pointer, press, paint, save, widths } = await show({ side: "below" });
  expect(handle.getAttribute("aria-orientation")).toBe("horizontal");
  handle.getBoundingClientRect = () => new DOMRect(0, 300, 500, 1);
  await pointer("pointerdown", 100, { clientY: 300 });
  await pointer("pointermove", 400, { clientY: 270 });
  await paint();
  expect(widths()).toEqual(["270px", "270"]);
  await pointer("lostpointercapture", 400, { clientY: 270 });
  await press("ArrowUp");
  await press("ArrowDown");
  await press("ArrowLeft");
  expect(save.mock.calls).toEqual([[270], [286], [270]]);
});
