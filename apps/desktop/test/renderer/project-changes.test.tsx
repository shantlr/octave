// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Project } from "@octave/contracts";
import { afterEach, expect, test, vi } from "vitest";
import { useProjectChanges } from "../../src/renderer/project-changes.ts";
import { useWorkspaceStore } from "../../src/renderer/workspace.ts";
import { workspace } from "../sample-workspace.ts";

afterEach(() => vi.unstubAllGlobals());

test("an edit stays on the screen when its answer arrives before the changed project", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const { dispatch } = useWorkspaceStore.getState();
  dispatch({ type: "loaded", workspace, saved: undefined });
  const updateProject = vi.fn((_: Project) => Promise.resolve({ status: "accepted" }));
  Object.assign(window, { octave: { updateProject } });

  const seen: string[] = [];
  let save!: (color: string) => void;
  let saved = 0;
  function Field() {
    const changes = useProjectChanges();
    const project = useWorkspaceStore((state) => state.workspace!.projects[0]!);
    const shown = changes(project, []);
    save = (color) => shown.save({ kind: "project", label: "Color", apply: (current) => ({ ...current, color }) });
    ({ saved } = shown);
    seen.push(shown.project.color);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Field />));
  await act(async () => save("#ff00aa"));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(updateProject).toHaveBeenCalledOnce();
  expect(saved).toBe(0);
  await act(async () => dispatch({ type: "event", event: { type: "project.changed", sequence: 1, project: updateProject.mock.calls[0]![0] } }));
  expect(saved).toBeGreaterThan(0);
  // From the old color to the new one, once.
  expect(seen.filter((color, index) => color !== seen[index - 1])).toEqual(["#000000", "#ff00aa"]);
  await act(async () => root.unmount());
});
