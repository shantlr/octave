// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { DroppedField } from "../../src/renderer/cleanup-fields.tsx";

const draw = (more: Partial<Parameters<typeof DroppedField>[0]>) => renderToStaticMarkup(<DroppedField wait="7d" hasProjectTiming={false} isIncluded disabled={false} onChange={() => {}} {...more} />);

test("Never disables the switch, keeps its state, and is honest about projects with their own timing", () => {
  expect(draw({ wait: "24h" })).toContain("local branch 24 hours after the discussion closes");
  expect(draw({})).not.toContain("disabled");
  const never = draw({ wait: "never" });
  expect(never).toMatch(/aria-checked="true"[^>]* disabled/);
  expect(never).toContain("Dropped worktrees and branches are kept.");
  expect(draw({ wait: "never", isIncluded: false })).toContain('aria-checked="false"');
  expect(draw({ wait: "never", hasProjectTiming: true })).toContain("are kept, except in projects with their own timing.");
});
