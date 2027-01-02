// @vitest-environment jsdom
import { act, Profiler } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import type { Implementation, WorkspaceEvent, Run } from "@octave/contracts";
import { workspace, discussion } from "../sample-workspace.ts";
import { App } from "../../src/renderer/app.tsx";
import { Composer } from "../../src/renderer/conversation/composer.tsx";
import { MessageThread } from "../../src/renderer/conversation/message-thread.tsx";
import { BriefPane } from "../../src/renderer/brief/brief-pane.tsx";
import { Markdown } from "../../src/renderer/markdown.tsx";
import { SessionGroup } from "../../src/renderer/session-group.tsx";

vi.mock("../../src/renderer/conversation/composer.tsx", { spy: true });
vi.mock("../../src/renderer/conversation/message-thread.tsx", { spy: true });
vi.mock("../../src/renderer/brief/brief-pane.tsx", { spy: true });
vi.mock("../../src/renderer/markdown.tsx", { spy: true });
vi.mock("../../src/renderer/session-group.tsx", { spy: true });

test("concurrent streams, typing and status changes", async () => {
  const runs = ["a", "b"].flatMap((discussionId) =>
    Array.from(
      { length: 50 },
      (_, i): Run => ({
        discussionId,
        id: discussionId + i,
        submissionId: discussionId + i,
        status: i === 49 ? "streaming" : "completed",
        agent: { backendId: "sample", modelId: null, thinkingId: null },
        effectiveAgent: null,
        failure: null,
        usage: null,
      }),
    ),
  );
  const snapshot = {
    ...workspace,
    discussions: ["a", "b", "c"].map((id) => discussion(id)),
    older: { a: null, b: null, c: null },
    runs,
    entries: runs.flatMap(({ id: runId, discussionId }) =>
      (["user", "agent"] as const).map((role) => ({ id: runId + role, runId, discussionId, role, text: role === "user" ? "A question" : "A reply" })),
    ),
  };
  let emit!: (event: WorkspaceEvent) => void;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  const getWorkspace = vi.fn(async () => snapshot);
  const disk = new Map<string, string>();
  const saveDraft = vi.fn(async (id: string, text: string) => {
    disk.set(id, text);
    return { status: "saved" };
  });
  vi.stubGlobal("octaveTerminal", { onEvent: () => () => {}, getState: async () => [] });
  vi.stubGlobal("octave", {
    onNotification: vi.fn(),
    onPageEscape: () => vi.fn(),
    onPageExpand: () => vi.fn(),
    onCoreStopped: vi.fn(),
    onOpenSettings: vi.fn(),
    onWorkspaceEvent: (listener: typeof emit) => {
      emit = listener;
      return vi.fn();
    },
    getInstance: async () => ({ profileKind: "personal" }),
    reportReady: vi.fn(),
    getWorkspace,
    getDraft: async (id: string) => ({ status: "loaded", text: disk.get(id) ?? "" }),
    prompts: { get: async () => ({ status: "loaded", text: "" }) },
    saveDraft,
    memory: { getReplies: async () => [] },
    editors: { look: async () => null },
  });
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  let duration = 0;
  await act(async () =>
    root.render(
      <Profiler
        id="app"
        onRender={(_, __, ms) => {
          duration += ms;
        }}
      >
        <App />
      </Profiler>,
    ),
  );
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Brief"]')!.click());
  expect(document.querySelector(".brief-pane")).toBeTruthy();
  let sequence = 0;
  const append = (discussionId: string, text: string) =>
    emit({ type: "entry.appended", discussionId, entryId: discussionId + "49agent", text, sequence: ++sequence });
  await act(async () => append("b", "!"));
  const counts = () => ({
    rows: vi.mocked(SessionGroup).mock.calls.filter(([p]) => p.parent.id === "c").length,
    composer: vi.mocked(Composer).mock.calls.length,
    thread: vi.mocked(MessageThread).mock.calls.length,
    pane: vi.mocked(BriefPane).mock.calls.length,
    earlier: vi.mocked(Markdown).mock.calls.filter(([p]) => p.entryId === "a0agent").length,
    latest: vi.mocked(Markdown).mock.calls.filter(([p]) => p.entryId === "a49agent").length,
  });
  vi.clearAllMocks();
  duration = 0;
  let latency = 0;
  const input = document.querySelector("textarea")!;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  const streams = counts(),
    typing = counts();
  function record(total: ReturnType<typeof counts>) {
    const next = counts();
    for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += next[key];
    vi.clearAllMocks();
  }
  for (let i = 0; i < 10; i++) {
    for (const id of ["a", "b"]) await act(async () => append(id, " " + i));
    record(streams);
    const start = performance.now();
    await act(async () => {
      setter.call(input, input.value + i);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    latency += performance.now() - start;
    record(typing);
  }
  await act(async () => emit({ type: "run.changed", sequence: ++sequence, run: { ...runs.at(-1)!, status: "completed" } }));
  const status = counts();
  expect(document.querySelector('[data-session="b"] [data-status]')?.textContent).toBe("New");
  const renderMs = duration;
  const switches = [];
  for (let i = 0; i < 5; i++) {
    const start = performance.now();
    await act(async () => document.querySelectorAll<HTMLButtonElement>(".projects .discussion")[1]!.click());
    switches.push(performance.now() - start);
    expect(document.querySelector('[data-message="b49agent"] .markdown')?.textContent).toBe("A reply! 0 1 2 3 4 5 6 7 8 9");
    await act(async () => document.querySelectorAll<HTMLButtonElement>(".projects .discussion")[0]!.click());
    expect(document.querySelector("textarea")?.value).toBe("0123456789");
  }
  console.log({ streams, typing, status, renderMs, latency: latency / 10, firstMs: switches[0], medianMs: switches.toSorted((a, b) => a - b)[2] });
  const implementation: Implementation = {
    id: "work",
    discussionId: "b",
    planningDiscussionId: null,
    repositoryId: "repo",
    repositoryName: "Example",
    scope: { type: "goal", title: "Example", markdown: "Example" },
    baseRef: "refs/heads/main",
    base: "base",
    targetRef: null,
    branch: null,
    agent: runs[0]!.agent,
    setupCommand: null,
    setup: { state: "none", exitCode: null, output: "" },
    status: "preparing",
    issue: null,
    isDropped: false,
    completion: null,
  };
  await act(async () => emit({ type: "implementation.changed", sequence: ++sequence, implementation }));
  vi.clearAllMocks();
  await act(async () => emit({ type: "implementation.changed", sequence: ++sequence, implementation: { ...implementation, status: "starting" } }));
  expect(document.querySelector('[data-session="b"] [data-status]')?.textContent).toBe("Starting");
  expect(counts().rows).toBe(0);
  // One event is missing. The repair includes the next chunk, but not the one after it.
  const recovered = {
    ...snapshot,
    sequence: sequence + 3,
    entries: snapshot.entries.map((entry) => (entry.id === "a49agent" ? { ...entry, text: "Recovered!" } : entry)),
  };
  getWorkspace.mockResolvedValueOnce(recovered);
  sequence++;
  await act(async () => {
    append("a", "Recovered");
    append("a", "!");
    append("a", " Next");
  });
  expect(getWorkspace).toHaveBeenCalledTimes(1);
  expect(document.querySelector('[data-message="a49agent"] .markdown')?.textContent).toBe("Recovered! Next");
  expect(document.querySelector("textarea")?.value).toBe("0123456789");
  saveDraft.mockResolvedValueOnce({ status: "rejected" });
  await act(async () => {
    const field = document.querySelector("textarea")!;
    setter.call(field, "Keep this");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(document.querySelector(".composer")?.textContent).toContain("Your last change was not saved.");
  await act(async () => document.querySelectorAll<HTMLButtonElement>(".projects .discussion")[1]!.click());
  await act(async () => document.querySelectorAll<HTMLButtonElement>(".projects .discussion")[0]!.click());
  expect(document.querySelector("textarea")?.value).toBe("Keep this");
  // Leaving tried once more.
  expect(disk.get("a")).toBe("Keep this");
  expect(document.querySelector(".composer")?.textContent).not.toContain("Your last change was not saved.");
  // An open confirmation needs live status, but the other groups stay untouched.
  await act(async () => {
    emit({ type: "run.changed", sequence: ++sequence, run: { ...runs[49]!, status: "completed" } });
    emit({ type: "implementation.changed", sequence: ++sequence, implementation: { ...implementation, planningDiscussionId: "a" } });
  });
  const menu = document.querySelector<HTMLElement>(".session-parent .menu")!;
  HTMLDialogElement.prototype.showModal = vi.fn();
  HTMLDialogElement.prototype.close = vi.fn();
  menu.hidePopover = vi.fn();
  await act(async () => menu.querySelector<HTMLButtonElement>("button:last-child")!.click());
  expect(document.querySelector(".session-close")?.textContent).toContain("Preparing");
  vi.clearAllMocks();
  await act(async () => emit({
    type: "implementation.changed", sequence: ++sequence,
    implementation: { ...implementation, planningDiscussionId: "a", status: "starting" },
  }));
  expect(document.querySelector(".session-close")?.textContent).toContain("Starting");
  expect(counts().rows).toBe(0);
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  expect(streams).toMatchObject({ rows: 0, composer: 0, earlier: 0, pane: 0, thread: 0 });
  expect(streams.latest).toBeGreaterThanOrEqual(10);
  expect(typing).toMatchObject({ rows: 0, thread: 0 });
  expect(status.rows).toBe(0);
});
