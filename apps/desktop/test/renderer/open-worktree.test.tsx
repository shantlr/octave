// @vitest-environment jsdom
import type { EditorSettings, Implementation } from "@octave/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { useEditors } from "../../src/renderer/editors/editors.ts";
import { EditorSetting } from "../../src/renderer/editors/editor-setting.tsx";
import { OpenRepositoryItems } from "../../src/renderer/editors/open-folder.tsx";
import { explainNoWorktree, OpenWorktree } from "../../src/renderer/editors/open-worktree.tsx";

const work = { discussionId: "d", repositoryId: "r", status: "started", branch: "octave/price", issue: null, completion: null } as unknown as Implementation;
const completion = (state: string, issue: object | null = null) => ({ completion: { status: "merged", cleanup: { state, issue } } }) as unknown as Partial<Implementation>;

test("the button says why there is no worktree, and stays usable where there is one", () => {
  const cases: [Partial<Implementation>, string | undefined][] = [
    [{}, undefined],
    [{ status: "preparing", branch: null }, "The worktree is still being prepared"],
    [{ status: "setting-up" }, undefined],
    [{ status: "blocked", branch: null }, "There is no worktree yet"],
    [{ issue: { code: "discarded", message: "" } }, "The worktree was removed"],
    // Only a click finds out whether it is back.
    [{ issue: { code: "checkout-missing", message: "" } }, undefined],
    [completion("kept"), undefined],
    [completion("pending"), "The worktree is being removed"],
    [completion("pending", { code: "process-inside", message: "" }), undefined],
    [completion("removed"), "The worktree was removed after the merge"],
  ];
  for (const [change, reason] of cases) expect(explainNoWorktree({ ...work, ...change })).toBe(reason);
});

test("nothing shows where Octave cannot open editors, and a blocked button opens nothing", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let settings: EditorSettings | null = null;
  const open = vi.fn();
  vi.stubGlobal("octave", { editors: { look: async () => settings, open } });
  HTMLElement.prototype.hidePopover = () => {};
  const place = document.body.appendChild(document.createElement("div"));
  const root = createRoot(place);
  const draw = (implementation: Implementation) => act(async () => root.render(<><OpenWorktree implementation={implementation} stopped={false} onEditor={() => {}} /><OpenRepositoryItems repositories={[]} stopped={false} onOpen={open} /><EditorSetting /></>));
  await draw(work);
  expect(place.childElementCount).toBe(0);

  settings = { installed: [{ id: "zed", name: "Zed" }], current: { id: "zed", name: "Zed" }, home: "/home/me" };
  await act(async () => useEditors.setState({ settings }));
  await draw({ ...work, status: "preparing", branch: null });
  const button = place.querySelector<HTMLButtonElement>(".open-code")!;
  expect(button.dataset["tip"]).toBe("The worktree is still being prepared");
  await act(async () => button.click());
  expect(open).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});
