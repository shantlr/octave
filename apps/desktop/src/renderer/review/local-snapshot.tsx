import { useEffect, useState } from "react";
import type { CompletionResults } from "@octave/contracts";
import { Button } from "../ui/button.tsx";

type Result = CompletionResults["completion.snapshot"];
const problems = {
  busy: "The testing folder may be in use. Close programs using it and try again.",
  edited: "Local edits found. Move your changes out of the testing folder before refreshing.",
  unsupported: "This copy contains unsupported files or links outside the project.",
  "too-large": "This project exceeds the snapshot limit of 128 MB or 100,000 files.",
  unavailable: "Could not save this snapshot. Check the runner connection and local storage, then try again.",
};

interface Props {
  discussionId: string;
  runner: string;
  branch: string;
  count: number | undefined;
  merged: boolean;
  disabled: boolean;
}

export function LocalSnapshot({ discussionId, runner, branch, count, merged, disabled }: Props) {
  const [path, showPath] = useState<string | null>();
  const [busy, saving] = useState(false);
  const [notice, report] = useState("");
  useEffect(() => {
    let current = true;
    if (busy) return;
    async function check() {
      const result = await window.octave.completion.snapshotStatus(discussionId).catch(() => undefined);
      if (!current) return;
      if (result?.status === "snapshot") showPath(result.path);
      else showPath(previous => previous ?? null);
    }
    void check();
    window.addEventListener("focus", check);
    const timer = merged ? window.setInterval(check, 30000) : undefined;
    return () => {
      current = false;
      window.removeEventListener("focus", check);
      window.clearInterval(timer);
    };
  }, [discussionId, busy, merged]);

  async function save() {
    saving(true);
    const result: Result = await window.octave.completion.snapshot(discussionId).catch(() => ({ status: "rejected", reason: "unavailable" } as const));
    saving(false);
    if (result.status === "rejected") return report(problems[result.reason]);
    report(path ? "Refreshed" : "Saved");
    showPath(result.path);
  }

  if (merged && !path) return null;
  return <div className="local-snapshot">
    <div className="snapshot-source">
      <b>{runner}</b><small>{branch}</small>
      {merged ? <span>Merged</span> : count !== undefined && count > 0 && <span>{count} uncommitted {count === 1 ? "file" : "files"}</span>}
    </div>
    {!merged && <div className="snapshot-action">
      <div>
        <b>Copy current files to this Mac</b>
        <small>Includes uncommitted work. Each refresh uses the same folder. Octave cleans it up in the background after merge.</small>
      </div>
      <Button isWorking={busy} disabled={disabled || path === undefined} onClick={save}>{path ? "Refresh snapshot" : "Save snapshot"}</Button>
    </div>}
    <div role="status">
      {merged ? "Merged · Snapshot queued for cleanup if unchanged" : busy ? `Reading current files on ${runner}…` : notice || (path ? "Saved" : "No local snapshot yet")}
      {path && <details><summary>Local testing folder</summary>
        <code>{path}</code>
        <button onClick={() => void window.octave.copyText(path)}>Copy path</button>
      </details>}
    </div>
  </div>;
}
