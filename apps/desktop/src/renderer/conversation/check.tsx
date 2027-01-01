import { RunDuration } from "./run-duration.tsx";
import { isLive, type BackgroundCheck, type Run } from "@octave/contracts";
import { useEffect, useState } from "react";
import { explainRejection } from "../agent-choice.tsx";
import { Button } from "../ui/button.tsx";

export function Elapsed({ check }: { check: BackgroundCheck }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (check.ended !== undefined) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [check.ended]);
  const seconds = Math.max(0, Math.floor(((check.ended ?? now) - check.started) / 1000));
  return <span className="elapsed">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>;
}

export function Check({ check, run, showDuration, canRetry }: { check: BackgroundCheck; run: Run; showDuration: boolean; canRetry: boolean }) {
  const [submission] = useState(() => `submission-${crypto.randomUUID()}`);
  const [problem, setProblem] = useState("");
  const [sending, setSending] = useState(false);
  const running = isLive(run.status) && check.ended === undefined;
  const unknown = !isLive(run.status) && run.status !== "completed" && check.exitCode === undefined;
  const label = running ? "Running" : unknown ? "Result unknown" : check.exitCode === undefined ? "Finished" : check.exitCode === 0 ? "Passed" : "Failed";
  async function retry() {
    setSending(true);
    const text = `Run this check again in the background and report its result. The shell command is ${JSON.stringify(check.command)}.`;
    const result = await window.octave.submitMessage(run.discussionId, submission, text, run.agent).catch(() => undefined);
    if (result?.status === "accepted") return;
    setSending(false);
    setProblem(result ? explainRejection(result) : "The check could not be sent.");
  }
  return (
    <>
      <details className="run-activity check">
        <summary className={`status ${running ? "working" : ""}`}>
          <strong>{label}</strong>
          <code title={check.command}>{check.command || "Shell command"}</code>
          {showDuration && <RunDuration run={run} />}
          <span className="activity-toggle"><Elapsed check={check} /></span>
        </summary>
        <pre>{check.output || "No output"}</pre>
      </details>
      {unknown && canRetry && check.command && (
        <div className="status">
          <Button className="quiet" isWorking={sending} onClick={() => retry()}>Run check again</Button>
          {problem}
        </div>
      )}
    </>
  );
}
