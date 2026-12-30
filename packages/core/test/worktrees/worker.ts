import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Worktrees, WorktreeError } from "../../src/worktrees/index.ts";
import type { Job } from "./fixture.ts";

const { root, request, action, resolution, killAt, pauseGit } = JSON.parse(process.argv[2] ?? "") as Job;
const worktrees = new Worktrees({
  root,
  afterStep: (step) => {
    if (step !== killAt) return;
    if (!pauseGit) process.kill(process.pid, "SIGKILL");
    else pauseCommand(pauseGit);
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
    case "discard":
      return worktrees.discard(request, { mayRemove: () => true, mayDeleteBranch: () => true });
    case "recover":
      return worktrees.recover(request, resolution);
    case "open-writer":
      // Ends like a crash, without a release.
      await worktrees.openWriter(request);
      process.kill(process.pid, "SIGKILL");
  }
}

// Only this disposable worker uses the wrapper. Keep the actual Git arguments visible
// to recovery after the worker dies, then run that exact command with the original PATH.
function pauseCommand(command: "move" | "remove") {
  process.env["ORIGINAL_PATH"] = process.env["PATH"];
  process.env["GATE"] = root;
  writeFileSync(join(root, "git"), `#!/bin/sh
export PATH="$ORIGINAL_PATH"
case " $* " in
  *" worktree ${command} "*) ;;
  *) exec git "$@" ;;
esac
[ "$PPID" = "${process.pid}" ] || exit 1
kill -KILL "$PPID" || exit 1
i=0
while [ ! -f "$GATE/release" ]; do
  [ -d "$GATE" ] && [ "$i" -lt 500 ] || exit 1
  sleep 0.02
  i=$((i + 1))
done
git "$@"
echo "$?" > "$GATE/result"
`, { mode: 0o700 });
  process.env["PATH"] = root + ":" + process.env["PATH"];
}
