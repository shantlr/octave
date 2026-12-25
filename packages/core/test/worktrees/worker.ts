import { Worktrees, WorktreeError } from "../../src/worktrees/index.ts";
import type { Job } from "./fixture.ts";

const { root, request, action, resolution, killAt, killAfterMs } = JSON.parse(process.argv[2] ?? "") as Job;
const worktrees = new Worktrees({
  root,
  afterStep: (step) => {
    if (step !== killAt) return;
    const kill = () => process.kill(process.pid, "SIGKILL");
    if (killAfterMs === undefined) kill();
    else setTimeout(kill, killAfterMs);
  },
});

try {
  const value = await run();
  process.stdout.write(JSON.stringify({ value }));
} catch (error) {
  if (!(error instanceof WorktreeError)) throw error;
  process.stdout.write(JSON.stringify({ error: error.code }));
}

async function run() {
  switch (action) {
    case "prepare":
      return worktrees.prepare(request);
    case "cleanup":
      return worktrees.cleanup(request);
    case "recover":
      return worktrees.recover(request, resolution);
    case "open-writer":
      // Ends like a crash, without a release.
      await worktrees.openWriter(request);
      process.kill(process.pid, "SIGKILL");
  }
}
