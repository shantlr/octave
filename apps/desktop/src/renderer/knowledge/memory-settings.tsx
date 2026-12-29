import { Checkbox } from "../controls.tsx";
import type { WorkspaceData } from "../workspace-state.ts";
import type { BackgroundRequest, BackgroundSkip, MemorySettings, MemoryUsage } from "@octave/contracts";
import { useEffect, useState } from "react";
import { Select } from "../select.tsx";
import { formatCount, formatTokens } from "../usage-text.ts";

const allowances = [0, 50_000, 100_000, 200_000, 500_000, 1_000_000];

const skips: Record<BackgroundSkip, string> = {
  "no-budget": "What is left of the allowance is not enough for a request. They go on when there is room again.",
  "limit-reached": "They wait, because your subscription has reached its limit.",
  "unsupported-backend": "The agent of that discussion cannot do this in the background, so its messages stay as they are.",
  "backend-unavailable": "They wait, because the agent of that discussion is not available.",
  "nothing-usable": "The messages that wait have nothing that may be looked at.",
};

const outcomes: Record<BackgroundRequest["status"], string> = { running: "Running", completed: "Completed", cancelled: "Stopped", failed: "Failed", uncertain: "Ended with Octave" };

const times = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const count = (number: number, one: string, many = `${one}s`) => `${formatCount(number)} ${number === 1 ? one : many}`;

function describeTokens({ status, tokens, countedTokens }: BackgroundRequest) {
  if (status === "running") return `Up to ${formatTokens(countedTokens)}`;
  if (tokens === null) return countedTokens === 0 ? "Nothing used" : `Use unknown, counted as ${formatTokens(countedTokens)}`;
  return formatTokens(tokens);
}

/** For the whole profile. Looking at the numbers uses no agent. */
export function MemorySettingsPage({ workspace, memoryVersion, disabled }: { workspace: WorkspaceData; memoryVersion: number; disabled: boolean }) {
  const { isCapturing, backgroundTokens } = workspace.memorySettings;
  const isOff = workspace.catalog.backends.find(({ id }) => id === "claude-code")?.isOff;
  const [isSaving, setIsSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const [usage, setUsage] = useState<MemoryUsage | "failed">();

  useEffect(() => {
    if (disabled) return;
    let isCurrent = true;
    const keep = (next: MemoryUsage | "failed") => {
      if (isCurrent) setUsage(next);
    };
    window.octave.memory.getUsage().then(keep, () => keep("failed"));
    return () => {
      isCurrent = false;
    };
  }, [memoryVersion, disabled]);

  const save = async (change: Partial<MemorySettings>) => {
    // The field stays enabled meanwhile, because it would lose the focus and with it the keys.
    if (isSaving) return;
    setIsSaving(true);
    setProblem("");
    try {
      await window.octave.memory.saveSettings({ isCapturing, backgroundTokens, ...change });
    } catch {
      setProblem("Could not save this. Try again.");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <>
      <h2>Memory</h2>
      <p className="lead">For all projects. What Octave knows already stays and goes along with messages, whatever you choose here.</p>
      <label className="notification-option">
        <Checkbox disabled={disabled} checked={isCapturing} onChange={({ target }) => void save({ isCapturing: target.checked })} />
        <span>
          Remember what I settle
          <small>While an agent replies, it can report decisions and preferences from your messages. Messages you send while this is off are never read later.</small>
        </span>
      </label>
      <Select
        label="Background requests"
        options={[...new Set([...allowances, backgroundTokens])].toSorted((a, b) => a - b).map((tokens) => ({ value: String(tokens), label: tokens === 0 ? "None" : `Up to ${formatTokens(tokens)} in 24 hours` }))}
        value={String(backgroundTokens)}
        disabled={disabled || !isCapturing}
        onChange={(value) => void save({ backgroundTokens: Number(value) })}
      />
      <p className="memory-note">
        Extra requests that look again at messages no agent could report on, once a discussion is quiet. {isOff ? "The agent that does this is turned off, so none are made." : "They use your Claude subscription, only for discussions with Claude Code."} The allowance stops new requests. One that is under way can end a little above it.
      </p>
      {problem && <p role="alert">{problem}</p>}
      {usage === "failed" ? <p role="alert">The numbers could not be read.</p> : usage && <Usage usage={usage} workspace={workspace} />}
    </>
  );
}

function Usage({ usage: { background, latest, waitingMessages, lastSkip, replies }, workspace }: { usage: MemoryUsage; workspace: WorkspaceData }) {
  const { isCapturing, backgroundTokens } = workspace.memorySettings;
  const isOn = isCapturing && backgroundTokens > 0;
  return (
    <section aria-label="Last 24 hours">
      <h3>Last 24 hours</h3>
      <dl className="memory-usage">
        <dt>Background requests</dt>
        <dd>
          {isOn ? `${formatCount(background.countedTokens)} of ${formatTokens(backgroundTokens)}` : formatTokens(background.countedTokens)}
          <small>{count(background.requests, "request")}</small>
        </dd>
        <dt>Reports in replies</dt>
        <dd>
          {`${count(replies.reports, "report")} in ${count(replies.replies, "reply", "replies")}, ${formatCount(replies.savedCount)} saved`}
          <small>Their tokens are part of each reply. No agent says how many.</small>
        </dd>
        <dt>Waiting</dt>
        <dd>
          {count(waitingMessages, "message")}
          {waitingMessages > 0 && <small>{!isOn ? "Nobody looks at them while background requests are off." : lastSkip ? skips[lastSkip] : "Looked at when their discussion has been quiet for a while and there are enough of them."}</small>}
        </dd>
      </dl>
      {latest.length > 0 && (
        <>
          <h3>Latest background requests</h3>
          <ul className="rows" aria-label="Latest background requests">
            {latest.map((request) => (
              <li key={request.id} className="row">
                <span className="name">
                  {workspace.discussions.find(({ id }) => id === request.discussionId)?.title ?? "A discussion"}
                  <small>
                    {times.format(request.startedAt)} · {outcomes[request.status]}
                    {request.status === "completed" && `, ${formatCount(request.savedCount)} saved`}
                  </small>
                </span>
                <small>{describeTokens(request)}</small>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
