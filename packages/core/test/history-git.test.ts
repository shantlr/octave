import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "vitest";
import { gitHistory } from "../src/history-git.ts";

test("fixed Git actions read history without invoking configured programs or touching the index", () => {
  const root = mkdtempSync(join(tmpdir(), "history-"));
  try {
    const git = (...args: string[]) => execFileSync("/usr/bin/git", args, { cwd: root });
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Sample");
    git("config", "user.email", "sample@example.org");
    writeFileSync(join(root, "first"), "needle\n");
    git("add", "first");
    git("commit", "-qm", "begin");
    git("tag", "initial");
    git("mv", "first", "second");
    git("commit", "-qm", "rename");
    git("config", "diff.external", "touch unsafe");
    git("config", "core.fsmonitor", "touch unsafe");
    writeFileSync(join(root, "second"), "changed\n");
    writeFileSync(join(root, "extra"), "new\n");
    const index = () => readFileSync(join(root, ".git/index"));
    const before = index();
    const tool = gitHistory(() => [root], true);
    const read = (action: string, args = {}) => {
      const reply = tool.call({ action, ...args });
      expect(reply.isError, reply.text).toBe(false);
      expect(reply.text).toContain("Mac copy");
      return JSON.parse(reply.text).output;
    };
    const path = "second";
    const pair = { from: "initial", to: "main" };
    expect(read("changes")).toContain("changed");
    expect(read("changes")).toContain("extra");
    expect(read("commits", { text: "needle" })).toContain("begin");
    expect(read("show")).toContain("rename");
    expect(read("fileHistory", { path })).toContain("begin");
    expect(read("lineHistory", { path, start: 1 })).toContain("needle");
    expect(read("blame", { path })).toContain("Sample");
    expect(read("file", { ref: "initial", path: "first" })).toBe("needle\n");
    expect(read("search", { text: "needle" })).toContain("second");
    expect(read("diff", pair)).toContain("second");
    expect(read("unique", pair)).toContain("rename");
    expect(read("tags", { contains: "initial" })).toContain("initial");
    expect(read("branches")).toContain("main");
    expect(read("reflog")).toContain("rename");
    for (const args of [{ ref: "--output=unsafe" }, { path: "--output=unsafe" }, { repository: 1 }, { path: "../outside" }, { unknown: true }]) {
      expect(tool.call({ action: "show", ...args }).isError).toBe(true);
    }
    expect(index()).toEqual(before);
    expect(existsSync(join(root, "unsafe"))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
