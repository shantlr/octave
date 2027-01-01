import { useState } from "react";
import type { Discussion, Entry, Run } from "@octave/contracts";
import { Icon } from "../controls.tsx";
import { useWorkspaceStore } from "../workspace.ts";
import { Button } from "../ui/button.tsx";

export function FinishedThreads({ run, fallback }: { run: Run; fallback: string }) {
  const discussions = useWorkspaceStore(state => state.workspace!.discussions);
  const threads = discussions.filter(d => d.focus?.mainId === run.discussionId && d.focus.finished?.submissionId === run.submissionId);
  return threads.length ? threads.map(d => <Digest key={d.id} discussion={d} />) : <p>{fallback}</p>;
}

function Digest({ discussion }: { discussion: Discussion }) {
  const [entries, show] = useState<Entry[]>([]);
  const [before, older] = useState<number | null>(null);
  const [pending, wait] = useState(false);
  const [failed, report] = useState(false);
  async function load() {
    if (pending) return;
    wait(true);
    const result = await window.octave.getHistory(discussion.id, before).catch(() => undefined);
    wait(false);
    report(result?.status !== "loaded");
    if (result?.status === "loaded") {
      show(current => [...result.page.entries, ...current]);
      older(result.page.older);
    }
  }
  return <section className="thread-digest">
    <strong><Icon name="check" small /> {discussion.title} · Finished</strong>
    {discussion.focus?.finished?.summary || discussion.focus?.question}
    <details onToggle={event => { if (event.currentTarget.open && !entries.length) void load(); }}>
      <summary>Read thread</summary>
      {(before !== null || failed) && <Button className="quiet" isWorking={pending} onClick={() => load()}>{failed ? "Try again" : "Show earlier messages"}</Button>}
      {entries.map(entry => <p key={entry.id}><b>{entry.role === "user" ? "You" : "Agent"}</b> {entry.text}</p>)}
    </details>
  </section>;
}
