// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { draftOf } from "../../src/renderer/conversation/selectors.ts";
import { useWorkspaceStore } from "../../src/renderer/workspace.ts";
import { workspace } from "../sample-workspace.ts";

test("draft and navigation consumers can read and write independently through a prop-free parent", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("octave", { saveDraft: async () => ({ status: "saved" }) });
  const host = document.createElement("div");
  const root = createRoot(host);
  const renders = { draft: 0, selection: 0 };
  function Draft() {
    const text = useWorkspaceStore(draftOf("a"));
    const editDraft = useWorkspaceStore((state) => state.editDraft);
    renders.draft++;
    return <button onClick={() => void editDraft("a", "Keep this")}>{text}</button>;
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
  await act(async () => buttons[0]!.click());
  expect(renders).toEqual({ draft: 2, selection: 1 });
  await act(async () => buttons[1]!.click());
  expect(renders).toEqual({ draft: 2, selection: 2 });
  expect(host.textContent).toBe("Keep thisb");
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

test("an older save failure cannot invalidate a newer save of the same words", async () => {
  const first = Promise.withResolvers<{ status: string }>();
  const saveDraft = vi.fn(async () => ({ status: "saved" })).mockReturnValueOnce(first.promise);
  vi.stubGlobal("octave", { saveDraft });
  const { dispatch, editDraft } = useWorkspaceStore.getState();
  dispatch({ type: "loaded", workspace });
  const pending = editDraft("a", "Original");
  await editDraft("a", "Changed");
  await editDraft("a", "Original");
  first.reject(new Error("Late failure"));
  await pending;
  expect(useWorkspaceStore.getState().failedDrafts.has("a")).toBe(false);
  vi.unstubAllGlobals();
});
