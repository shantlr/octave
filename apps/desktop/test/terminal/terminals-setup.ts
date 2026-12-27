import { expect, vi } from "vitest";

// Shared by the test files beside it. Each file is a process of its own, so they run at the same time.

/** Ends as soon as it is true. Real shells take long while other worktrees keep the computer busy. */
export const until = (check: () => unknown, timeout = 20_000) => vi.waitFor(() => expect(check()).toBeTruthy(), { timeout, interval: 20 });

/** Computed by the shell, so the echo of what was typed never looks like its answer. */
export const pidIn = (text: string, label = "PID") => Number(new RegExp(`${label}=(\\d+)`).exec(text)?.[1]);
