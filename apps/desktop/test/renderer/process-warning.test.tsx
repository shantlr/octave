// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { ProcessWarning } from "../../src/renderer/implementation/process-warning.tsx";

test("an unreadable list can recover, unknown measurements differ from zero, and an empty check clears the warning", async () => {
  const process = { name: "worker", pid: 35, parent: 1, seconds: 65, cpu: null, rssKiB: null };
  const processes = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce([process])
    .mockResolvedValueOnce([{ ...process, cpu: 0, rssKiB: 0 }]).mockResolvedValueOnce([]);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("octave", { implementations: { processes } });
  Object.assign(HTMLDialogElement.prototype, { showModal: vi.fn(), close: vi.fn() });
  const element = document.createElement("div");
  const root = createRoot(element);
  const click = async (label: string) => {
    const button = Array.from((element.querySelector("dialog") ?? element).querySelectorAll("button")).find(button => button.textContent === label);
    await act(async () => button!.click());
  };
  try {
    await act(async () => root.render(<ProcessWarning id="one" disabled={false} />));
    expect(element.textContent).toContain("could not read the process list");
    await click("Check again");
    await click("View 1 process");
    expect(element.querySelector("dialog")?.textContent).toContain("——");
    await click("Check again");
    expect(element.querySelector("dialog")?.textContent).toContain("0.0%0.0 MB");
    await click("Check again");
    expect(element.textContent).toBe("");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  }
});
