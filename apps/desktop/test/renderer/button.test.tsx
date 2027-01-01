// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { askAgent, useAsked } from "../../src/renderer/completion/asked.ts";
import { isMac } from "../../src/renderer/shortcuts.ts";
import { Button } from "../../src/renderer/ui/button.tsx";
import { Form } from "../../src/renderer/ui/form.tsx";
import { SubmitButton } from "../../src/renderer/ui/submit-button.tsx";

let element: HTMLElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  // jsdom has no top layer. Without this, the selector for open popovers throws.
  const all = document.querySelectorAll.bind(document);
  vi.spyOn(document, "querySelectorAll").mockImplementation((selector: string) => all(selector.replace(", :popover-open", "")));
  element = document.body.appendChild(document.createElement("div"));
  root = createRoot(element);
});
afterEach(async () => {
  await act(async () => root.unmount());
  element.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const show = (content: ReactNode) => act(async () => root.render(content));
const pass = (time: number) => act(async () => vi.advanceTimersByTime(time));
const find = (selector = "button") => element.querySelector<HTMLButtonElement>(selector)!;
const click = (selector?: string) => act(async () => find(selector).click());
const press = (target: Element) => act(async () => void target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", [isMac ? "metaKey" : "ctrlKey"]: true, bubbles: true, cancelable: true })));
const isLit = (selector?: string) => find(selector).dataset["lit"] === "true";

/** Work that ends when the test says so. */
function work() {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const begin = vi.fn(() => promise);
  return { begin, end: () => act(async () => resolve()), fail: () => act(async () => reject(new Error("No."))) };
}

test("turns off at once, shows the light from 200 ms on, and comes back at the end", async () => {
  const { begin, end } = work();
  await show(<Button workingText="Saving" onClick={begin}>Save</Button>);
  await click();
  expect(find().disabled).toBe(true);
  expect(find().getAttribute("aria-busy")).toBe("true");
  await pass(199);
  expect(isLit()).toBe(false);
  expect(find().textContent).toBe("Save");
  expect(find(".button-light")).toBeNull();
  await pass(1);
  expect(isLit()).toBe(true);
  expect(find(".button-light .border-light")).not.toBeNull();
  expect(find("[data-hidden=true]").textContent).toBe("Save");
  expect(find(".button-label").textContent).toBe("SaveSaving");
  await end();
  expect(isLit()).toBe(false);
  expect(find().disabled).toBe(false);
  expect(find().hasAttribute("aria-busy")).toBe(false);
  expect(find().textContent).toBe("Save");
});

test("work that ends sooner never shows it, and a click without work changes nothing", async () => {
  const { begin, end } = work();
  await show(<Button onClick={begin}>Save</Button>);
  await click();
  await pass(150);
  await end();
  await pass(1000);
  expect(find(".button-light")).toBeNull();
  await show(<Button onClick={() => {}}>Open</Button>);
  await click();
  expect(find().disabled).toBe(false);
});

test("comes back after a failure", async () => {
  const { begin, fail } = work();
  await show(<Button onClick={() => begin().catch(() => {})}>Save</Button>);
  await click();
  await pass(300);
  expect(isLit()).toBe(true);
  await fail();
  expect(find().disabled).toBe(false);
  expect(isLit()).toBe(false);
});

test("a double click starts it once, and only that button lights up", async () => {
  const { begin } = work();
  await show(<><Button id="one" onClick={begin}>Save</Button><Button id="two" onClick={begin}>Discard</Button></>);
  await act(async () => {
    find("#one").click();
    find("#one").click();
  });
  await pass(300);
  expect(begin).toHaveBeenCalledTimes(1);
  expect(isLit("#one")).toBe(true);
  expect(isLit("#two")).toBe(false);
});

test("keeps its words while it waits, whatever changes around it", async () => {
  const { begin, end } = work();
  const Save = ({ count }: { count: number }) => <Button onClick={begin}>Save {count}</Button>;
  await show(<Save count={3} />);
  await click();
  await show(<Save count={0} />);
  expect(find().textContent).toBe("Save 3");
  await end();
  expect(find().textContent).toBe("Save 0");
});

test("shows work that was started elsewhere, and can answer without a delay", async () => {
  await show(<Button isWorking>Fetch</Button>);
  expect(find().disabled).toBe(true);
  await pass(200);
  expect(isLit()).toBe(true);
  await show(<Button isWorking={false}>Fetch</Button>);
  expect(isLit()).toBe(false);
  await show(<Button isInstant isWorking>Ask</Button>);
  expect(isLit()).toBe(true);
});

test("the focus comes back with the button, unless the person went on elsewhere", async () => {
  const first = work();
  await show(<><input /><Button onClick={first.begin}>Save</Button></>);
  const start = () => act(async () => {
    find().focus();
    find().click();
    // What browsers do with a focused button that turns off.
    find().blur();
  });
  await start();
  await first.end();
  expect(document.activeElement).toBe(find());
  const second = work();
  await show(<><input /><Button onClick={second.begin}>Save</Button></>);
  await start();
  await act(async () => find("input").focus());
  await second.end();
  expect(document.activeElement).toBe(find("input"));
});

test.each(["click", "shortcut", "Enter"])("a form that waits takes no second %s", async (way) => {
  const { begin, end } = work();
  await show(<Form onSubmit={begin}><textarea /><button type="button" /><Button type="button" id="cancel">Cancel</Button><SubmitButton>Save</SubmitButton></Form>);
  const submit = () => way === "click" ? click(".submit") : way === "shortcut" ? press(find("textarea")) : act(async () => element.querySelector("form")!.requestSubmit());
  await submit();
  await submit();
  await click(".submit");
  await press(find("textarea"));
  await act(async () => element.querySelector("form")!.requestSubmit());
  expect(begin).toHaveBeenCalledTimes(1);
  await pass(200);
  expect(isLit(".submit")).toBe(true);
  expect(isLit("#cancel")).toBe(false);
  expect(find("#cancel").disabled).toBe(false);
  await end();
  expect(find(".submit").disabled).toBe(false);
  await submit();
  expect(begin).toHaveBeenCalledTimes(2);
});

test("a request to the agent stays until a look that began after it was accepted", async () => {
  const Asked = ({ id, lookedAt }: { id: string; lookedAt: number }) => <p>{useAsked(id, "resolve", lookedAt) ?? "ask"}</p>;
  const said = () => element.querySelector("p")!.textContent;
  await show(<Asked id="one" lookedAt={5} />);
  expect(said()).toBe("ask");
  const { promise, resolve } = Promise.withResolvers<{ status: string }>();
  let asking!: Promise<unknown>;
  await act(async () => void (asking = askAgent("one", "resolve", () => promise)));
  expect(said()).toBe("sending");
  // It belongs to one discussion.
  await show(<Asked id="two" lookedAt={5} />);
  expect(said()).toBe("ask");
  // A look that ends now cannot know the answer yet.
  await show(<Asked id="one" lookedAt={performance.now()} />);
  expect(said()).toBe("sending");
  await act(async () => { vi.advanceTimersByTime(50); resolve({ status: "accepted" }); await asking; });
  expect(said()).toBe("sent");
  await show(<Asked id="one" lookedAt={performance.now() + 1} />);
  expect(said()).toBe("ask");
});

test("a request that was refused or got lost can be made again at once", async () => {
  const Asked = () => <p>{useAsked("three", "commit", 0) ?? "ask"}</p>;
  await show(<Asked />);
  for (const ask of [async () => ({ status: "rejected" }), async () => { throw new Error("Lost."); }]) {
    await act(async () => void (await askAgent("three", "commit", ask)));
    expect(element.textContent).toBe("ask");
  }
});
