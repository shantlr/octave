// @vitest-environment jsdom
import type { UpdateComparison, UpdateOverview, UpdateState } from "@octave/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { UpdatesPage } from "../../src/renderer/updates/updates-page.tsx";
import { useUpdates } from "../../src/renderer/updates/use-updates.ts";

vi.mock("../../src/renderer/ui/opal-current.ts", () => ({ animateCurrent: () => undefined }));

const same: UpdateComparison = { installed: "aaaaaaaaaa", main: "aaaaaaaaaabb", relation: "same", ahead: 0, commits: [], problem: null };
const ahead: UpdateComparison = { ...same, main: "bbbbbbbbbbbb", relation: "ahead", ahead: 1, commits: [{ revision: "bbbbbbbbbbbb", subject: "Improve titles" }] };

let root: Root;
let host: HTMLElement;
let looks: { answer: (overview: UpdateOverview | null) => void; fail: () => void }[];
let change: (state: UpdateState) => void;

function Page() {
  return <UpdatesPage updates={useUpdates(true)!} />;
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  looks = [];
  Object.assign(window, { octave: { updates: {
    look: () => new Promise<UpdateOverview | null>((resolve, reject) => looks.push({ answer: resolve, fail: () => reject(new Error("Gone")) })),
    onChange: (listener: typeof change) => {
      change = listener;
      return () => {};
    },
  } } });
  host = document.createElement("div");
  root = createRoot(host);
  await act(async () => root.render(<Page />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  Reflect.deleteProperty(window, "octave");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const words = () => ["strong", "p"].map((name) => host.querySelector(`[role=status] ${name}`)!.textContent);
const isBusy = () => !!host.querySelector('.update-versions .opal[data-active="true"]');
const wait = (time: number) => act(async () => void vi.advanceTimersByTime(time));
const comeBack = () => act(async () => void window.dispatchEvent(new Event("focus")));
const answer = (comparison: UpdateComparison, state: UpdateState = { status: "idle" }) => act(async () => looks.at(-1)!.answer({ state, comparison }));
const fail = () => act(async () => looks.at(-1)!.fail());

test("the first check shows opal after 200 ms and clears it with the result", async () => {
  await wait(199);
  expect(isBusy()).toBe(false);
  await wait(1);
  expect(isBusy()).toBe(true);
  expect(host.querySelector(".opal")?.getAttribute("aria-label")).toBe("Checking local main");
  expect(host.textContent).not.toContain("Checking");
  await answer(same);
  expect(isBusy()).toBe(false);
  expect(words()).toEqual(["Octave is up to date", "Installed build matches local main."]);
});

test("a refresh keeps the last result as the previous check, and a fast one shows nothing", async () => {
  await answer(same);
  await comeBack();
  await wait(199);
  expect(words()[0]).toBe("Octave is up to date");
  await answer(same);
  await wait(1000);
  expect(isBusy()).toBe(false);

  await comeBack();
  await wait(200);
  expect(isBusy()).toBe(false);
  expect(words()).toEqual(["Octave is up to date", "Installed build matches local main."]);
  await answer(ahead);
  expect(isBusy()).toBe(false);
  expect(words()).toEqual(["Update available", "Local main is 1 commit ahead."]);
});

test("only the latest of two checks counts", async () => {
  await comeBack();
  await wait(200);
  await act(async () => looks[0]!.answer({ state: { status: "idle" }, comparison: same }));
  expect(isBusy()).toBe(true);
  await answer(ahead);
  await act(async () => looks[0]!.fail());
  expect(isBusy()).toBe(false);
  expect(words()[0]).toBe("Update available");
});

test("a failed check ends the indicator and does not pass off the old result as new", async () => {
  await wait(200);
  await fail();
  expect(isBusy()).toBe(false);
  expect(words()).toEqual(["Updates are unavailable", "Local main could not be checked."]);
  expect(host.querySelector("dl")!.textContent).not.toContain("…");
  await comeBack();
  await answer(same);
  await comeBack();
  await wait(200);
  await fail();
  expect(isBusy()).toBe(false);
  expect(words()).toEqual(["Last check · Octave is up to date", "Local main could not be checked."]);
  await comeBack();
  await answer(same);
  expect(words()[0]).toBe("Octave is up to date");
});

test("a check hides neither a rebuild nor why one failed", async () => {
  await answer(ahead);
  await act(async () => change({ status: "running", phase: "building", revision: "bbbbbbbbbbbb" }));
  await comeBack();
  await wait(1000);
  expect(isBusy()).toBe(false);
  expect(words()).toEqual(["Building Octave…", "Building from local main · bbbbbbb"]);
  await act(async () => change({ status: "failed", message: "The build broke.", hasLog: true }));
  await wait(200);
  expect(isBusy()).toBe(false);
  expect(words()).toEqual(["Update failed", "The build broke."]);
  await answer(ahead, { status: "failed", message: "The build broke.", hasLog: true });
  expect(words()).toEqual(["Update failed", "The build broke."]);
});
