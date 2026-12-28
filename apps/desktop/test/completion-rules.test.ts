import { expect, test } from "vitest";
import { mergeRules } from "../src/renderer/completion/completion-rules.ts";

const delivery = { mode: "local", targetRef: null, removesCheckout: true } as const;
const preview = {
  delivery, token: null,
  blocked: { code: "uncommitted" as const, count: 1, message: "", files: [] },
  uncommitted: { files: ["a"], count: 1, version: "v1", hasMixedEdits: false, commitToken: "commit" },
};

test("the worktree goes unless the settings or the checkbox say otherwise", () => {
  const kept = { ...preview, delivery: { ...delivery, removesCheckout: false } };
  expect(mergeRules(preview).removesCheckout).toBe(true);
  expect(mergeRules({ ...preview, delivery: null }).removesCheckout).toBe(true);
  expect(mergeRules(kept).removesCheckout).toBe(false);
  expect(mergeRules(preview, false).removesCheckout).toBe(false);
  expect(mergeRules(kept, true).removesCheckout).toBe(true);
});

test("commit and merge requires the original token and cleanup choice", () => {
  const rules = mergeRules(preview);
  expect(rules.showCleanup).toBe(true);
  expect(rules.canConfirm).toBe(false);
  const confirm = rules.confirmationNeeded;
  expect(mergeRules(preview, undefined, confirm).canConfirm).toBe(true);
  expect(mergeRules(preview, false, confirm).canConfirm).toBe(false);
  const changed = { ...preview, uncommitted: { ...preview.uncommitted, commitToken: "updated" } };
  expect(mergeRules(changed, undefined, confirm).canConfirm).toBe(false);
  expect(mergeRules({ ...preview, uncommitted: null }, undefined, confirm).showCleanup).toBe(false);
  const direct = mergeRules({ ...preview, blocked: null, uncommitted: null, token: "merge" }, undefined, confirm);
  expect(direct).toMatchObject({ direct: "merge", canConfirm: false, showCleanup: true });
  const manual = mergeRules({ ...preview, delivery: { ...delivery, mode: "manual" } }, undefined, confirm);
  expect(manual).toMatchObject({ showMerge: false, canConfirm: false, showCleanup: false });
});
