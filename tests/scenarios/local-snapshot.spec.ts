import { join } from "node:path";
import { build } from "vite";
import { expect, test } from "../support/lab.ts";

// Mount the real Review control in Electron with a scripted bridge. The SSH
// fixture tests the same operations through the core with a real repository.
test("Review saves, refreshes and preserves a locally edited testing copy", async ({ lab }) => {
  const { page } = await lab.open("snapshot");
  const root = join(process.cwd(), "apps/desktop/src/renderer");
  const entry = join(root, "snapshot-example.tsx");
  const bundle = await build({
    root, configFile: false, logLevel: "error",
    build: { write: false, lib: { entry, name: "SnapshotExample", formats: ["iife"] } },
    plugins: [{
      name: "snapshot-example",
      resolveId: id => id === entry ? id : null,
      load: id => id !== entry ? null : `
        import { createRoot } from "react-dom/client";
        import { LocalSnapshot } from "./review/local-snapshot.tsx";
        const pane = document.createElement("div");
        pane.className = "review";
        pane.style.cssText = "width:820px;height:auto;position:fixed;inset:30px auto auto 30px;background:var(--paper);z-index:10000";
        document.body.append(pane);
        createRoot(pane).render(<LocalSnapshot discussionId="sample" runner="Paris VPS" branch="feature/filters" count={2} merged={false} disabled={false} />);
      `,
    }],
    define: { "window.octave": "globalThis.exampleBridge", "process.env.NODE_ENV": JSON.stringify("production") },
  });
  const result = Array.isArray(bundle) ? bundle[0] : bundle;
  if (!result || !("output" in result)) throw Error("No snapshot component");
  await page.evaluate(() => {
    let count = 0;
    const saved = () => ({ status: "snapshot", path: count ? "/Example/Local testing" : null });
    Object.assign(globalThis, { exampleBridge: { completion: {
      snapshotStatus: async () => saved(),
      snapshot: async () => ++count < 3 ? saved() : { status: "rejected", reason: "edited" },
    } } });
  });
  await page.evaluate(result.output[0].code);
  const control = page.locator(".local-snapshot");
  const capture = (name: string) => control.screenshot({ path: "test-reports/screenshots/snapshot-" + name + ".png", scale: "css", animations: "disabled" });
  const button = (name: string) => control.getByRole("button", { name });
  await expect(button("Save snapshot")).toBeEnabled();
  await capture("initial");
  await button("Save snapshot").click();
  await expect(control.getByRole("status")).toContainText("Saved");
  await button("Refresh snapshot").click();
  await expect(control.getByRole("status")).toContainText("Refreshed");
  await control.locator("summary").click();
  await capture("refreshed");
  await button("Refresh snapshot").click();
  await expect(control.getByRole("status")).toContainText("Local edits found");
  await capture("edited");
});
