// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { ImageDialog } from "../../src/renderer/image-dialog.tsx";

afterEach(() => vi.unstubAllGlobals());

test("a click in the preview does not reach the message that opened it", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  HTMLDialogElement.prototype.showModal = HTMLDialogElement.prototype.close = () => {};
  const behind = vi.fn();
  const close = vi.fn();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(
    <div onMouseDown={behind} onMouseMove={behind} onClick={behind}>
      <ImageDialog name="sheet.png" address="data:," status="" onClose={close} />
    </div>,
  ));
  const picture = document.querySelector(".picture")!;
  await act(async () => { for (const type of ["mousedown", "mousemove", "click"]) picture.dispatchEvent(new MouseEvent(type, { bubbles: true, detail: 1 })); });
  expect(behind).not.toHaveBeenCalled();
  await act(async () => document.querySelector<HTMLElement>("[aria-label=Close]")!.click());
  expect(close).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
  host.remove();
});
