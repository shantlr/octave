import { Opal } from "../ui/opal.tsx";
import { Dialog } from "../controls.tsx";
import { Select } from "../select.tsx";
import type { Commit, CommitBranch, CommitsResults, PushPreview } from "@octave/contracts";
import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/button.tsx";

interface Props {
  projectId: string;
  repositoryId: string;
  name: string;
  commit: Commit;
  branches: CommitBranch[];
  busy: boolean;
  loadedAt: number | undefined;
  onSending: (busy: boolean) => void;
  onNotice: (text: string) => void;
  refresh: () => void;
}

export function BranchActions(props: Props) {
  const { branches } = props;
  const [chosen, choose] = useState("");
  if (!branches.length) return null;
  const branch = branches.length === 1 ? branches[0]!.name : branches.find((item) => item.name === chosen)?.name;
  return (
    <div className="branch-actions opal-row">
      {branches.length > 1 && (
        <Select label="Local branch" value={branch ?? ""} onChange={choose} compact={branch ? {} : { text: "Choose local branch…" }}
          options={branches.map(({ name }) => ({ label: name, value: name }))} />
      )}
      {branch && <Action key={branch} {...props} branch={branch} />}
    </div>
  );
}

type Result = CommitsResults["commits.push"];
function failure(result: Result | undefined) {
  return result?.status === "blocked" ? result.message : "Could not verify or push the branch. Check repository access and fetch again. Local commits are safe.";
}

function Action({ projectId, repositoryId, name, commit, branch, busy, loadedAt, onSending, onNotice, refresh }: Props & { branch: string }) {
  const tip = commit.hash;
  const [remote, choose] = useState<string | null>(null);
  const [answer, setAnswer] = useState<Result>();
  const [checking, setChecking] = useState(false);
  const [review, setReview] = useState<PushPreview>();

  const sending = useRef(false);

  useEffect(() => {
    let current = true;
    if (busy) return;
    setChecking(true);
    void window.octave.commits.push(projectId, repositoryId, { branch, tip, remote, review: null })
      .catch(() => ({ status: "rejected", reason: "failed" }) as const)
      .then((result) => { if (current) { setAnswer(result); setChecking(false); } });
    return () => { current = false; };
  }, [projectId, repositoryId, branch, tip, remote, loadedAt, busy]);

  async function send(plan: PushPreview) {
    if (sending.current) return;
    sending.current = true;
    onSending(true);
    onNotice("");
    const result = await window.octave.commits.push(projectId, repositoryId, { branch, tip, remote: plan.remote, review: plan.review }).catch(() => undefined);
    onNotice(result?.status === "sent" ? (plan.publish ? "Published " : "Pushed ") + branch + " to " + plan.destination + "." : failure(result));
    setReview(undefined);
    sending.current = false;
    onSending(false);
    refresh();
  }

  const displayed = review ?? answer;
  const loader = <Opal waiting={!displayed} label={`Checking ${branch}`} />;
  if (!displayed) return <>{loader}<small /></>;
  if (displayed.status !== "preview") return <>{loader}<small>{failure(displayed)}</small><button disabled>Push</button></>;
  const { destination, publish, commits, blocked, remotes } = displayed;
  const route = branch + " → " + destination;
  const label = publish ? "Publish " + branch : "Push " + commits.length + (commits.length === 1 ? " commit" : " commits");
  const synced = blocked === "Up to date";
  return (
    <>
      {loader}
      <div>
        <small>{synced ? "Already on " + destination : blocked ?? (publish ? "Local branch · No upstream" : "Latest on " + branch)}</small>
        {route}
      </div>
      {publish && remotes.length > 1 && (
        <Select label="Publish to remote" value={displayed.remote} onChange={choose} compact={{}}
          options={remotes.map((item) => ({ label: item, value: item }))} />
      )}
      <button disabled={busy || checking || !!blocked} onClick={() => setReview(displayed)}>
        {synced ? blocked : publish ? "Publish branch…" : blocked ? "Push" : "↑ Push " + commits.length}
      </button>
      {review && (
        <Dialog className="push-review" label="Review branch" onClose={() => { if (!sending.current) setReview(undefined); }}>
          <h3>{label}?</h3>
          {name} · {publish ? "New remote branch" : "Tracked branch"}<br />
          <strong>{route}</strong>
          {publish && <p>Create {destination} at {commit.shortHash} and set it as the upstream for {branch}. Your checkout stays unchanged.</p>}
          <ol>{(publish ? [commit] : commits).map((item) => <li key={item.hash}>{item.subject} <code>{item.hash.slice(0, 7)}</code></li>)}</ol>
          <div>
            <button disabled={busy} onClick={() => setReview(undefined)}>Cancel</button>
            <Button isWorking={busy} workingText={publish ? "Publishing" : "Pushing"} onClick={() => send(review)}>{label}</Button>
          </div>
        </Dialog>
      )}
    </>
  );
}
