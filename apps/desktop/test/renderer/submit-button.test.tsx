// @vitest-environment jsdom
import { act, createRef, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Dialog } from "../../src/renderer/controls.tsx";
import { isMac } from "../../src/renderer/shortcuts.ts";
import { SubmitButton } from "../../src/renderer/ui/submit-button.tsx";

let element: HTMLElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // jsdom has no top layer. Without this, the selector for open popovers throws.
  const all = document.querySelectorAll.bind(document);
  vi.spyOn(document, "querySelectorAll").mockImplementation((selector: string) => all(selector.replace(", :popover-open", "")));
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); },
    close(this: HTMLDialogElement) { this.removeAttribute("open"); },
  });
  element = document.body.appendChild(document.createElement("div"));
  root = createRoot(element);
});
afterEach(async () => {
  await act(async () => root.unmount());
  element.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

const show = (content: ReactNode) => act(async () => root.render(content));
async function press(target: Element, repeat = false) {
  const event = new KeyboardEvent("keydown", { key: "Enter", [isMac ? "metaKey" : "ctrlKey"]: true, repeat, bubbles: true, cancelable: true });
  await act(async () => void target.dispatchEvent(event));
  return event;
}
const find = (selector: string) => element.querySelector<HTMLElement>(selector)!;

test("submits the form around it from a text field, once for each press", async () => {
  const submit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
  await show(<><input id="outside" /><form onSubmit={submit}><textarea /><SubmitButton>Save</SubmitButton></form></>);
  await press(find("textarea"));
  expect(submit).toHaveBeenCalledTimes(1);
  // The key can still be down from what opened the form.
  expect((await press(find("textarea"), true)).defaultPrevented).toBe(true);
  await press(find("#outside"));
  expect(submit).toHaveBeenCalledTimes(1);
});

test("belongs to the whole dialog, also outside of its form", async () => {
  const click = vi.fn();
  await show(<Dialog label="Example" onClose={() => {}}><form><SubmitButton type="button" onClick={click}>Save</SubmitButton></form></Dialog>);
  await press(find("dialog .close"));
  expect(click).toHaveBeenCalledTimes(1);
});

test("keeps to a smaller place inside of a pane", async () => {
  const click = vi.fn();
  const question = createRef<HTMLElement>();
  await show(<aside><input id="outside" /><section ref={question}><input id="inside" /><SubmitButton within={question} onClick={click}>Close</SubmitButton></section></aside>);
  await press(find("#outside"));
  expect(click).not.toHaveBeenCalled();
  await press(find("#inside"));
  expect(click).toHaveBeenCalledTimes(1);
});

test("does nothing while it is disabled, also through a fieldset", async () => {
  const click = vi.fn();
  await show(<form><textarea /><SubmitButton type="button" disabled onClick={click}>Save</SubmitButton></form>);
  expect((await press(find("textarea"))).defaultPrevented).toBe(true);
  await show(<form><textarea /><fieldset disabled><SubmitButton type="button" onClick={click}>Save</SubmitButton></fieldset></form>);
  await press(find("textarea"));
  expect(click).not.toHaveBeenCalled();
});

test("shows the shortcut and tells assistive technology, unless another button has it", async () => {
  await show(<main><SubmitButton>Save</SubmitButton></main>);
  expect(find("button").getAttribute("aria-keyshortcuts")).toBe(isMac ? "Meta+Enter" : "Control+Enter");
  expect(find("kbd").textContent).toBe(isMac ? "⌘↵" : "Ctrl+↵");
  expect(find("kbd").getAttribute("aria-hidden")).toBe("true");

  const [first, second] = [vi.fn(), vi.fn()];
  await show(<main><SubmitButton shortcut={false} onClick={first}>One</SubmitButton><SubmitButton anywhere onClick={second}>Two</SubmitButton></main>);
  expect(find("button").hasAttribute("aria-keyshortcuts")).toBe(false);
  expect(find("button").querySelector("kbd")).toBeNull();
  await press(document.body);
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledTimes(1);
});

test("the main action of a page leaves text fields elsewhere alone", async () => {
  const click = vi.fn();
  await show(<><input id="outside" /><main><input id="inside" /><SubmitButton anywhere onClick={click}>Create</SubmitButton></main></>);
  await press(find("#outside"));
  expect(click).not.toHaveBeenCalled();
  await press(find("#inside"));
  expect(click).toHaveBeenCalledTimes(1);
});
