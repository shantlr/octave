import { expect, test } from "vitest";
import { cleanupFor, mergeRules } from "../src/renderer/completion/completion-rules.ts";

const delivery = { mode: "local", targetRef: null, removesCheckout: true } as const;
const ignored = { personal: [".env"], personalCount: 1, rebuildable: [], version: "first" };
const consent = { consent: true, version: ignored.version, removesCheckout: true };
const preview = {
  delivery, ignored, token: null,
  blocked: { code: "uncommitted" as const, count: 1, message: "", files: [] },
  uncommitted: { files: ["a"], count: 1, version: "v1", hasMixedEdits: false, commitToken: "commit" },
};

test("a removal preference alone never authorizes personal file deletion", () => {
  const clean = { delivery, ignored: { ...ignored, personalCount: 0, personal: [] } };
  expect(cleanupFor(clean).removesCheckout).toBe(true);
  expect(cleanupFor(clean, { ...consent, removesCheckout: false }).removesCheckout).toBe(false);
  expect(cleanupFor(preview)).toEqual({ removesCheckout: true, ignoredVersion: null });
  expect(cleanupFor({ delivery, ignored: null }, consent).removesCheckout).toBe(false);
});

test("consent applies only to the reviewed personal files", () => {
  expect(cleanupFor(preview, consent)).toEqual({ removesCheckout: true, ignoredVersion: "first" });
  const changed = { ...preview, ignored: { ...ignored, version: "second", personalCount: 2 } };
  expect(cleanupFor(changed, consent)).toEqual({ removesCheckout: true, ignoredVersion: null });
});

test("commit and merge requires the original token and cleanup terms", () => {
  const rules = mergeRules(preview, consent);
  expect(rules.showCleanup).toBe(true);
  expect(rules.canConfirm).toBe(false);
  const confirm = rules.confirmationNeeded;
  expect(mergeRules(preview, consent, confirm).canConfirm).toBe(true);
  expect(mergeRules(preview, undefined, confirm).canConfirm).toBe(false);
  const changed = { ...preview, uncommitted: { ...preview.uncommitted, commitToken: "updated" } };
  expect(mergeRules(changed, consent, confirm).canConfirm).toBe(false);
  expect(mergeRules({ ...preview, uncommitted: null }, consent, confirm).showCleanup).toBe(false);
  const direct = mergeRules({ ...preview, blocked: null, uncommitted: null, token: "merge" }, consent, confirm);
  expect(direct).toMatchObject({ direct: "merge", canConfirm: false, showCleanup: true });
  const manual = mergeRules({ ...preview, delivery: { ...delivery, mode: "manual" } }, consent, confirm);
  expect(manual).toMatchObject({ showMerge: false, canConfirm: false, showCleanup: false });
});
