// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { useDraft, useWorkspaceStore } from "../../src/renderer/workspace.ts";
import { workspace } from "../sample-workspace.ts";

test("draft and navigation consumers can read and write independently through a prop-free parent", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("octave", { getDraft: async () => ({ status: "loaded", text: "" }), saveDraft: async () => ({ status: "saved" }) });
  const host = document.createElement("div");
  const root = createRoot(host);
  const renders = { draft: 0, selection: 0 };
  function Draft() {
    const draft = useDraft("a");
    renders.draft++;
    return <button onClick={() => draft.edit("Keep this")}>{draft.text}</button>;
  }
  function Selection() {
    const selected = useWorkspaceStore((state) => state.selectedId);
    const dispatch = useWorkspaceStore((state) => state.dispatch);
    renders.selection++;
    return <button onClick={() => dispatch({ type: "selected", discussionId: "b" })}>{selected}</button>;
  }
  function Parent() {
    return (
      <>
        <Draft />
        <Selection />
      </>
    );
  }
  useWorkspaceStore.getState().dispatch({ type: "loaded", workspace });
  await act(async () => root.render(<Parent />));
  const buttons = host.querySelectorAll("button");
  renders.draft = 1;
  await act(async () => buttons[0]!.click());
  expect(renders).toEqual({ draft: 2, selection: 1 });
  await act(async () => buttons[1]!.click());
  expect(renders).toEqual({ draft: 2, selection: 2 });
  expect(host.textContent).toBe("Keep thisb");
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
