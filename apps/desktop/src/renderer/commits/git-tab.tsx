import { Checkbox } from "../controls.tsx";
import { commitDetailsWidths, type Commit, type CommitBranch, type ProjectRepository } from "@octave/contracts";
import { useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type RefObject } from "react";
import { createPortal } from "react-dom";
import { RepositoryChoice } from "../repository-choice.tsx";
import { ResizeHandle } from "../resize-handle.tsx";
import { repositoryProblems } from "../review/review-text.ts";
import { BranchActions } from "./branch-actions.tsx";
import { BranchFilter } from "./branch-filter.tsx";
import { CommitDetails } from "./commit-details.tsx";
import { CommitGraph } from "./commit-graph.tsx";
import { agoText } from "./commit-text.ts";
import { useCommits } from "./use-commits.ts";
import "./commits.css";

interface DetailsSize {
  /** The one that the person chose, for all projects. */
  detailsWidth: number | null;
  onDetailsWidth: (width: number) => Promise<unknown>;
}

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
  const [selected, setSelected] = useState<string>();
  const [trace, setTrace] = useState<string | null>(null);
  const now = useNow(loadedAt);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLParagraphElement>(null);
  const all = history?.branches ?? noBranches;
  const branches = useMemo(() => all.filter(({ isRemote }) => !isRemote || !hidesRemotes), [all, hidesRemotes]);
  // The details stay open until they are closed. When their commit leaves the list, they show the first one.
  const commit = selected === undefined ? undefined : history?.commits.find(({ hash }) => hash === selected) ?? history?.commits[0];
  useEffect(() => {
    if (commit && commit.hash !== selected) setSelected(commit.hash);
  }, [commit, selected]);
  const isOpen = commit !== undefined;
  // Below the list, the details can cover the row that opened them.
  useLayoutEffect(() => {
    if (isOpen) list.current?.querySelector("[data-selected]")?.scrollIntoView({ block: "nearest" });
  }, [isOpen]);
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

  const close = () => {
    const row = list.current?.querySelector<HTMLElement>("[data-selected] .subject");
    setSelected(undefined);
    row?.focus({ preventScroll: true });
  };

  const filter = (branch: CommitBranch | null) => {
    setTrace(null);
    choose(branch?.ref ?? null);
    if (branch && isOpen) setSelected(branch.tip);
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
            <button type="button" className="fetch" disabled={sending || isFetching || !history?.hasRemote} title={history && !history.hasRemote ? "This repository has no remote" : lastFetch ?? "Fetching remote updates"} onClick={fetch}>{isFetching && history?.hasRemote !== false ? "Fetching…" : "Fetch"}</button>
          </div>
          {problem && <p className="commit-problem" role="alert">{repositoryProblems[problem]}</p>}
          {fetchFailed && !problem && <p className="commit-problem" role="alert">Could not fetch. Check your connection and your access to the remote. Local history is still here.</p>}
        </>,
        toolbar,
      )}
      {notice && <div className="push-notice" role="status">{notice}</div>}
      {!history ? !problem && <div className="commit-box"><p className="none">Loading…</p></div> : history.commits.length === 0 ? <div className="commit-box"><p className="none">No commits yet.</p></div> : (
        <div className="commit-box" ref={box} data-open={isOpen || undefined}>
          <div className="commit-list" ref={list}>
            <CommitGraph
              commits={history.commits}
              branches={branches}
              center={shownRef ?? undefined}
              now={now}
              selected={commit?.hash}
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
            <p className="history-end" role="status" ref={end}>{isLoadingMore ? "Loading older commits…" : history.hasMore ? "" : "Beginning of history"}</p>
          </div>
          {commit && <DetailsPane actions={
            <BranchActions key={commit.hash} projectId={projectId} repositoryId={repositoryId} name={name}
              commit={commit} branches={all.filter((item) => !item.isRemote && item.tip === commit.hash)}
              busy={sending || isFetching} loadedAt={loadedAt} onSending={setSending} onNotice={setNotice} refresh={refresh} />
          } box={box} projectId={projectId} repositoryId={repositoryId} commit={commit} now={now} onClose={close} {...size} />}
        </div>
      )}
    </>
  );
}

/** What the list keeps, with the divider. The styles keep to the same numbers. */
const besideDetails = 401;
const aboveDetails = 111;
const heights = { min: 100, max: 1200 };

/** Beside the list, or below it in a narrow window. Only the styles decide that, so there is a divider for each. */
function DetailsPane({ actions, box, detailsWidth, onDetailsWidth, commit, ...rest }: DetailsSize & { actions: React.ReactNode; box: RefObject<HTMLDivElement | null>; commit: Commit } & ComponentProps<typeof CommitDetails>) {
  const pane = useRef<HTMLElement>(null);
  const id = useId();
  // The commits are on screen before one of them can be selected.
  const [standard] = useState(() => {
    const { clientWidth, clientHeight } = box.current!;
    return { width: Math.round(Math.max(commitDetailsWidths.min, Math.min(370, clientWidth * 0.28))), height: Math.round(Math.max(heights.min, clientHeight * 0.44)) };
  });
  const width = useRef(detailsWidth ?? standard.width);
  const height = useRef(standard.height);
  // The divider changes them from here on, without a render.
  useLayoutEffect(() => {
    box.current!.style.setProperty("--details-width", `${width.current}px`);
    box.current!.style.setProperty("--details-height", `${height.current}px`);
  }, [box]);
  useLayoutEffect(() => {
    pane.current!.scrollTo(0, 0);
  }, [commit.hash]);
  const shared = { className: "divider", label: "Resize commit details", describe: (size: number) => `${size} pixels`, "aria-controls": id, title: "Drag to resize · Double-click to reset", pane: box };
  return (
    <>
      <ResizeHandle {...shared} width={width} property="--details-width" limits={commitDetailsWidths} side="right" room={() => box.current!.clientWidth - besideDetails} reset={standard.width} save={onDetailsWidth} />
      <ResizeHandle {...shared} width={height} property="--details-height" limits={heights} side="below" room={() => box.current!.clientHeight - aboveDetails} reset={standard.height} />
      <aside ref={pane} id={id} aria-label="Commit details">{actions}<CommitDetails commit={commit} {...rest} /></aside>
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
