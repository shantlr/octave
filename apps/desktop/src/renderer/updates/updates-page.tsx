import { Opal } from "../ui/opal.tsx";
import { useEffect, useState } from "react";
import { Icon } from "../controls.tsx";
import { ariaKeys, isMac, label, rebuildKey } from "../shortcuts.ts";
import { describeUpdate, progress, shortRevision } from "./update-words.ts";
import type { UpdatesControl } from "./use-updates.ts";
import { Button } from "../ui/button.tsx";

export function UpdatesPage({ updates }: { updates: UpdatesControl }) {
  const { state, comparison, hasCheckFailed, look, start } = updates;
  const [logProblem, setLogProblem] = useState("");
  const isRunning = state.status === "running";
  const isCurrent = !isRunning && state.status !== "failed" && comparison?.relation === "same";
  const isChecking = updates.isChecking && !isRunning && !comparison;
  const { title, detail } = describeUpdate(state, comparison, { isChecking, hasCheckFailed });
  const unknown = hasCheckFailed && !isChecking ? "Unknown" : "";
  const commits = comparison?.commits ?? [];
  const hidden = (comparison?.ahead ?? 0) - commits.length;
  // A failure for the same reason has already said it.
  const problem = !isRunning && comparison?.main != null && !(state.status === "failed" && state.message === comparison.problem) ? comparison.problem : null;

  useEffect(look, [look]);

  const openLog = async () => {
    const { status } = await window.octave.updates.openLog().catch(() => ({ status: "failed" }));
    setLogProblem(status === "opened" ? "" : "There is no log of this update.");
  };

  return (
    <>
      <h2>Updates</h2>
      <p className="lead">Build Octave from your local main branch.</p>
      <section className="update-panel" aria-label="Build comparison">
        <div className="update-status" data-failed={state.status === "failed" || undefined}>
          <span className="update-icon"><Icon name={isCurrent ? "check" : state.status === "failed" ? "alert" : "update"} /></span>
          <div role="status">
            <strong>{title}</strong>
            <p>{detail}</p>
          </div>
        </div>
        <div className="update-versions" aria-busy={isChecking}>
          <Opal waiting={isChecking} label="Checking local main" />
          <dl>
            <div><dt>Installed</dt><dd>{comparison ? shortRevision(comparison.installed) : unknown}</dd></div>
            <div><dt>Local main</dt><dd>{comparison ? (comparison.main === null ? "Not found" : shortRevision(comparison.main)) : unknown}</dd></div>
          </dl>
        </div>
        <div className="update-fold" inert={!isRunning}>
          <div>
            <div className="update-track" role="progressbar" aria-label="Rebuild progress" aria-valuetext={title} aria-valuenow={isRunning ? progress[state.phase] : 0}>
              <div style={{ width: `${isRunning ? progress[state.phase] : 0}%` }} />
            </div>
          </div>
        </div>
        <div className="update-actions">
          <Button className="primary" aria-keyshortcuts={isMac ? ariaKeys(rebuildKey) : undefined} isWorking={isRunning} workingText="Rebuilding" onClick={start}>
            Rebuild &amp; Restart {isMac && <kbd>{label(rebuildKey)}</kbd>}
          </Button>
          {state.status === "failed" && state.hasLog && <Button className="outline" onClick={openLog}>Open log</Button>}
        </div>
      </section>
      {problem && <p className="update-problem" role="alert">{problem}</p>}
      {logProblem && <p className="update-problem" role="alert">{logProblem}</p>}
      <p className="update-note">
        {isRunning
          ? "You can close Settings and keep working. Octave will restart when the build is ready."
          : state.status === "restarted" && isCurrent
            ? "Octave restarted and reconnected to your sessions."
            : "Keep working during the build. Octave will restart automatically and reconnect to your running sessions."}
      </p>
      <div className="update-fold" inert={isRunning || commits.length === 0}>
        <section aria-label="Incoming commits">
          <h3>Included in this update</h3>
          <ul className="update-commits">
            {commits.map(({ revision, subject }) => (
              <li key={revision}>
                <span title={subject}>{subject}</span>
                <code>{shortRevision(revision)}</code>
              </li>
            ))}
            {hidden > 0 && <li><span>{hidden} more</span></li>}
          </ul>
        </section>
      </div>
    </>
  );
}
