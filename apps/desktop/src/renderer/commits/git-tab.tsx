import type { CommitBranch, ProjectRepository } from "@octave/contracts";
import { useEffect, useId, useMemo, useState } from "react";
import { repositoryProblems } from "../review/review-text.ts";
import { BranchFilter } from "./branch-filter.tsx";
import { CommitDetails } from "./commit-details.tsx";
import { CommitGraph } from "./commit-graph.tsx";
import { agoText } from "./commit-text.ts";
import { useCommits } from "./use-commits.ts";
import "./commits.css";

/** The commits of a project, one repository at a time. */
export function GitTab({ projectId, repositories }: { projectId: string; repositories: ProjectRepository[] }) {
  const name = useId();
  const [chosen, setChosen] = useState<string>();
  const [hidesRemotes, setHidesRemotes] = useState(false);
  // The chosen one can leave the project in the meantime.
  const active = repositories.find(({ id }) => id === chosen) ?? repositories[0];
  if (!active) return <p className="none">Add a repository in Settings to see its commits.</p>;
  return (
    <section className="git-tab" aria-label="Commit history">
      {repositories.length > 1 && (
        <div role="radiogroup" aria-label="Repository" className="repository-choice">
          {repositories.map((repository) => (
            <label key={repository.id} title={repository.path}>
              <input type="radio" name={name} checked={repository === active} onChange={() => setChosen(repository.id)} />
              <span>{repository.name}</span>
            </label>
          ))}
        </div>
      )}
      {/* Nothing of one repository may stay for another. */}
      <Repository key={active.id} projectId={projectId} repositoryId={active.id} hidesRemotes={hidesRemotes} onHideRemotes={setHidesRemotes} />
    </section>
  );
}

const noBranches: CommitBranch[] = [];

function Repository({ projectId, repositoryId, hidesRemotes, onHideRemotes }: { projectId: string; repositoryId: string; hidesRemotes: boolean; onHideRemotes: (hides: boolean) => void }) {
  const { history, shownRef, loadedAt, problem, ref, isFetching, fetchFailed, choose, loadMore, fetch } = useCommits(projectId, repositoryId, hidesRemotes);
  const [selected, setSelected] = useState<string>();
  const [trace, setTrace] = useState<string | null>(null);
  const now = useNow(loadedAt);
  const all = history?.branches ?? noBranches;
  const branches = useMemo(() => all.filter(({ isRemote }) => !isRemote || !hidesRemotes), [all, hidesRemotes]);
  // Without a choice, the first one. What a fetch adds above it must not take its place.
  const commit = history?.commits.find(({ hash }) => hash === selected) ?? history?.commits[0];
  useEffect(() => {
    if (commit && commit.hash !== selected) setSelected(commit.hash);
  }, [commit, selected]);

  const filter = (branch: CommitBranch | null) => {
    setTrace(null);
    choose(branch?.ref ?? null);
    if (branch) setSelected(branch.tip);
  };
  const hideRemotes = (hides: boolean) => {
    onHideRemotes(hides);
    const isRemote = (ref: string | null) => all.some((branch) => branch.ref === ref && branch.isRemote);
    if (!hides) return;
    if (isRemote(ref)) filter(null);
    if (isRemote(trace)) setTrace(null);
  };
  const lastFetch = isFetching ? undefined : !history?.fetchedAt ? "Not fetched yet" : `Fetched ${agoText(history.fetchedAt, now)}`;

  return (
    <>
      <div className="commit-tools">
        <label className="hide-remotes"><input type="checkbox" checked={hidesRemotes} onChange={(event) => hideRemotes(event.target.checked)} />Hide remotes</label>
        <BranchFilter branches={branches} value={ref} onChange={filter} />
        <button type="button" className="fetch" disabled={isFetching || !history?.hasRemote} title={history && !history.hasRemote ? "This repository has no remote" : lastFetch ?? "Fetching remote updates"} onClick={fetch}>{isFetching && history?.hasRemote !== false ? "Fetching…" : "Fetch"}</button>
      </div>
      {problem && <p className="commit-problem" role="alert">{repositoryProblems[problem]}</p>}
      {fetchFailed && !problem && <p className="commit-problem" role="alert">Could not fetch. Check your connection and your access to the remote. Local history is still here.</p>}
      {!history ? !problem && <div className="commit-box"><p className="none">Loading…</p></div> : !commit ? <div className="commit-box"><p className="none">No commits yet.</p></div> : (
        <div className="commit-box">
          <div className="commit-list">
            <CommitGraph
              commits={history.commits}
              branches={branches}
              center={shownRef ?? undefined}
              now={now}
              selected={commit.hash}
              traced={branches.find((branch) => branch.ref === trace)}
              onSelect={setSelected}
              onTrace={setTrace}
              showsRemotes={!hidesRemotes}
              describeUpstream={({ name, upstream }) => (
                <>
                  <b>{name} compared with {upstream!.name}</b>
                  <p>{upstream!.ahead} ahead, {upstream!.behind} behind</p>
                  <small>{lastFetch ?? `Checking ${upstream!.name}…`}</small>
                </>
              )}
            />
            {history.hasMore && <button type="button" className="older-commits" onClick={loadMore}>Show older commits</button>}
          </div>
          <aside aria-label="Commit details"><CommitDetails projectId={projectId} repositoryId={repositoryId} commit={commit} now={now} /></aside>
        </div>
      )}
    </>
  );
}

/** Ages go on while the page is open. */
function useNow(since: number | undefined) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [since]);
  return now;
}
