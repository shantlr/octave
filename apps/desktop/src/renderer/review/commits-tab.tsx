import type { CommitBranch, ImplementationCommits } from "@octave/contracts";
import { useMemo, useRef, useState } from "react";
import { CommitGraph } from "../commits/commit-graph.tsx";
import { DetailsPane } from "../commits/details-pane.tsx";
import { useCommitSelection } from "../commits/use-commit-selection.ts";
import { useNow } from "../commits/use-now.ts";
import { useSlow } from "../use-slow.ts";
import { Message } from "./message.tsx";
import { repositoryProblems } from "./review-text.ts";
import type { CommitsState } from "./use-implementation-commits.ts";
import "../commits/commits.css";

interface CommitsTabProps {
  state: CommitsState;
  projectId: string;
  repositoryId: string;
  /** Its checkout is on another machine. */
  isRemote: boolean;
  /** The branch that it started from, and the one that it goes to. */
  startName: string;
  targetName: string;
}

/** The commits of an implementation, until its merge. */
export function CommitsTab({ state, isRemote, startName, targetName, ...place }: CommitsTabProps) {
  const isSlow = useSlow(state.status === "loading");
  switch (state.status) {
    case "loading":
      return isSlow && <p className="none" role="status">Loading…</p>;
    case "merged":
      return <Message title="This work was merged">Its commits are listed here only until the merge. The project’s Git tab shows what was merged.</Message>;
    case "failed":
      return (
        <Message title="The commits cannot be read">
          {isRemote && state.reason === "workspace-unavailable" ? "They come from the runner, once it can be reached and its agent has finished." : state.reason === "unknown-implementation" ? "This implementation has no checkout." : repositoryProblems[state.reason]} This page looks again by itself.
        </Message>
      );
    case "loaded":
      if (state.commits.length > 0) return <History {...state} {...place} startName={startName} />;
      return state.source === state.start.hash ? (
        <Message title="No commits yet">The branch is where it started. This page looks again by itself.</Message>
      ) : (
        <Message title="No commits left to merge">{targetName} already has every commit of this branch.</Message>
      );
  }
}

function History({ commits, start, startName, projectId, repositoryId }: ImplementationCommits & Pick<CommitsTabProps, "startName" | "projectId" | "repositoryId">) {
  const { list, commit, select, close } = useCommitSelection(commits);
  // The width of the project page is for a wider place, so this one is a choice of its own.
  const [detailsWidth, setDetailsWidth] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const now = useNow(commits[0]!.at);
  const tip = commits[0]!.hash;
  const branches = useMemo((): CommitBranch[] => [{ ref: "refs/heads/own", name: "", isRemote: false, isDefault: true, tip, upstream: null }], [tip]);
  const origin = useMemo(() => ({ commit: start, label: `Started from ${startName}` }), [start, startName]);
  return (
    <div className="commit-box" ref={box} data-open={commit !== undefined || undefined}>
      <div className="commit-list" ref={list}>
        <CommitGraph commits={commits} start={origin} branches={branches} center={undefined} now={now} selected={commit?.hash} onSelect={select} />
      </div>
      {commit && <DetailsPane box={box} projectId={projectId} repositoryId={repositoryId} commit={commit} now={now} onClose={close} detailsWidth={detailsWidth} onDetailsWidth={async (width) => setDetailsWidth(width)} />}
    </div>
  );
}
