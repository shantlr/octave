// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import { explainResolution, recordMerge, resolveConflict } from "../../src/renderer/completion/conflicts.ts";

test("one request per conflict while sending, with the same submission ID after a lost reply", async () => {
  const conflict = { ref: "refs/heads/main", version: "tips" };
  recordMerge("a", { status: "rejected", reason: "not-merged", conflict });
  const askResolution = vi.fn().mockRejectedValueOnce(new Error("lost reply")).mockResolvedValueOnce({ status: "accepted" });
  vi.stubGlobal("octave", { completion: { askResolution } });
  try {
    const first = resolveConflict("a", conflict);
    const second = resolveConflict("a", conflict);
    expect(askResolution).toHaveBeenCalledTimes(1);
    expect(explainResolution(await first)).toContain("Could not confirm");
    await second;
    expect(await resolveConflict("a", conflict)).toMatchObject({ status: "accepted" });
    expect(askResolution.mock.calls[0]).toEqual(["a", expect.any(String), "tips"]);
    expect(askResolution.mock.calls[1]).toEqual(askResolution.mock.calls[0]);
  } finally {
    vi.unstubAllGlobals();
  }
});
