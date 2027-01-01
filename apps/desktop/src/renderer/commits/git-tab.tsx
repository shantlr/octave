import { Opal } from "../ui/opal.tsx";
import { Checkbox } from "../controls.tsx";
import type { CommitBranch, ProjectRepository } from "@octave/contracts";
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { RepositoryChoice } from "../repository-choice.tsx";
import { repositoryProblems } from "../review/review-text.ts";
import { BranchActions } from "./branch-actions.tsx";
import { BranchFilter } from "./branch-filter.tsx";
import { CommitGraph } from "./commit-graph.tsx";
import { agoText } from "./commit-text.ts";
import { DetailsPane, type DetailsSize } from "./details-pane.tsx";
import { useCommitSelection } from "./use-commit-selection.ts";
import { useCommits } from "./use-commits.ts";
import { useNow } from "./use-now.ts";
import { Button } from "../ui/button.tsx";
import "./commits.css";

interface GitTabProps extends DetailsSize {
  projectId: string;
  repositories: ProjectRepository[];
  /** Beside the tabs of the page. The controls go there. */
  toolbar: HTMLElement | null;
}

/** The commits of a project, one repository at a time. */
export function GitTab({ projectId, repositories, toolbar, ...size }: GitTabProps) {
  const [chosen, setChosen] = useState<string>();
  const [hidesRemotes, setHidesRemotes] = useState(false);
  // The chosen one can leave the project in the meantime.
  const active = repositories.find(({ id }) => id === chosen) ?? repositories[0];
  if (!active) return <section className="git-tab"><p className="none">Add a repository in Settings to see its commits.</p></section>;
  return (
    <section className="git-tab" aria-label="Commit history">
      {toolbar && repositories.length > 1 && createPortal(
        <RepositoryChoice label="Repository" options={repositories.map(({ id, name, path }) => ({ id, name, title: path }))} chosen={active.id} onChoose={setChosen} />,
        toolbar,
      )}
      {/* Nothing of one repository may stay for another. */}
      <Repository name={active.name} key={active.id} projectId={projectId} repositoryId={active.id} hidesRemotes={hidesRemotes} onHideRemotes={setHidesRemotes} toolbar={toolbar} {...size} />
    </section>
  );
}

/** How many pixels below the visible commits the end of the list begins to count as near. */
const nearEnd = 160;
const noBranches: CommitBranch[] = [];

interface RepositoryProps extends DetailsSize {
  name: string;
  projectId: string;
  repositoryId: string;
  hidesRemotes: boolean;
  onHideRemotes: (hides: boolean) => void;
  toolbar: HTMLElement | null;
}

function Repository({ name, projectId, repositoryId, hidesRemotes, onHideRemotes, toolbar, ...size }: RepositoryProps) {
  const { history, shownRef, loadedAt, problem, ref, isFetching, fetchFailed, isLoadingMore, choose, loadMore, fetch, refresh } = useCommits(projectId, repositoryId, hidesRemotes);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState("");
  const [trace, setTrace] = useState<string | null>(null);
  const now = useNow(loadedAt);
  const box = useRef<HTMLDivElement>(null);
  const { list, commit, select, close } = useCommitSelection(history?.commits);
  const end = useRef<HTMLParagraphElement>(null);
  const all = history?.branches ?? noBranches;
  const branches = useMemo(() => all.filter(({ isRemote }) => !isRemote || !hidesRemotes), [all, hidesRemotes]);
  useLayoutEffect(() => {
    list.current?.scrollTo(0, 0);
  }, [shownRef]);

  const loadNext = useEffectEvent(loadMore);
  // Watching anew after each answer also notices an end that is still near. After a failure, only scrolling back to it asks again.
  useEffect(() => {
    if (!history?.hasMore || !end.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.at(-1)!.isIntersecting) loadNext();
    }, { root: list.current, rootMargin: `0px 0px ${nearEnd}px` });
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [history]);

  const filter = (branch: CommitBranch | null) => {
    setTrace(null);
    choose(branch?.ref ?? null);
    if (branch && commit) select(branch.tip);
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
      {toolbar && createPortal(
        <>
          <div className="commit-tools">
            <label className="hide-remotes"><Checkbox checked={hidesRemotes} onChange={(event) => hideRemotes(event.target.checked)} />Hide remotes</label>
            <BranchFilter branches={branches} value={ref} onChange={filter} />
            <Button type="button" className="fetch" isWorking={isFetching && history?.hasRemote !== false} workingText="Fetching" disabled={sending || isFetching || !history?.hasRemote} title={history && !history.hasRemote ? "This repository has no remote" : lastFetch ?? "Fetching remote updates"} onClick={fetch}>Fetch</Button>
          </div>
          {problem && <p className="commit-problem" role="alert">{repositoryProblems[problem]}</p>}
          {fetchFailed && !problem && <p className="commit-problem" role="alert">Could not fetch. Check your connection and your access to the remote. Local history is still here.</p>}
        </>,
        toolbar,
      )}
      {notice && <div className="push-notice" role="status">{notice}</div>}
      <div className="commit-box" ref={box} data-open={commit !== undefined || undefined}>
        <Opal waiting={!history && !problem} label="Loading commits" />
        {history && (history.commits.length === 0 ? <p className="none">No commits yet.</p> : <>
          <div className="commit-list" ref={list}>
            <CommitGraph
              commits={history.commits}
              branches={branches}
              center={shownRef ?? undefined}
              now={now}
              selected={commit?.hash}
              onSelect={select}
              names={{
                traced: branches.find((branch) => branch.ref === trace),
                onTrace: setTrace,
                showsRemotes: !hidesRemotes,
                describeUpstream: ({ name, upstream }) => (
                  <>
                    <b>{name} compared with {upstream!.name}</b>
                    <p>{upstream!.ahead} ahead, {upstream!.behind} behind</p>
                    <small className="opal-region"><Opal waiting={!lastFetch} label={`Checking ${upstream!.name}`} />{lastFetch}</small>
                  </>
                ),
              }}
            />
            <p className="history-end" role="status" ref={end}><Opal waiting={isLoadingMore} label="Loading older commits" />{!isLoadingMore && !history.hasMore && "Beginning of history"}</p>
          </div>
          {commit && <DetailsPane actions={
            <BranchActions key={commit.hash} projectId={projectId} repositoryId={repositoryId} name={name}
              commit={commit} branches={all.filter((item) => !item.isRemote && item.tip === commit.hash)}
              busy={sending || isFetching} loadedAt={loadedAt} onSending={setSending} onNotice={setNotice} refresh={refresh} />
          } box={box} projectId={projectId} repositoryId={repositoryId} commit={commit} now={now} onClose={close} {...size} />}
        </>)}
      </div>
    </>
  );
}
