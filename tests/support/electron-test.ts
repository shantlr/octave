import { test as base } from "@playwright/test";
import { acquireElectronSlot } from "../../tools/test-lock.ts";

// Queue before launching any apps. Waiting for other checkouts must not
// consume the scenario's own timeout, and cleanup still occupies the slot.
export const test = base.extend<{ electronSlot: void }>({
  electronSlot: [async ({}, use, info) => {
    const start = performance.now();
    const release = await acquireElectronSlot();
    try {
      info.annotations.push({ type: "slot-wait-ms", description: String(Math.round(performance.now() - start)) });
      await use();
    } finally {
      release();
    }
  }, { auto: true, timeout: 0 }],
});
