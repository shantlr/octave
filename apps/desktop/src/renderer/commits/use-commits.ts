import { commitPage, type CommitHistory, type CommitQuery, type CommitsResults } from "@octave/contracts";
import { useEffect, useState } from "react";

type Problem = Exclude<Extract<CommitsResults["commits.list"], { status: "rejected" }>["reason"], "unknown-branch">;

interface Loaded {
  /** The branch that this history was asked for, which can still be the one before. */
  shownRef: string | null;
  history: CommitHistory;
  loadedAt: number;
}

/** The commits of one repository. It fetches once by itself, and nothing waits for that. The owner gives each repository a new one. */
export function useCommits(projectId: string, repositoryId: string, hidesRemotes: boolean) {
  const [ref, setRef] = useState<string | null>(null);
  const [limit, setLimit] = useState(commitPage);
  const [loaded, setLoaded] = useState<Loaded>();
  const [problem, setProblem] = useState<Problem>();
  const [isFetching, setIsFetching] = useState(false);
  const [fetchFailed, setFetchFailed] = useState(false);
  /** Each new number is a fetch. */
  const [fetchCount, setFetchCount] = useState(1);
  /** Each new number looks at the repository again. */
  const [version, setVersion] = useState(0);

  useEffect(() => {
    // Only the answer to the latest question counts.
    let isCurrent = true;
    const query: CommitQuery = { ref, hidesRemotes, limit };
    void window.octave.commits.list(projectId, repositoryId, query).catch(() => ({ status: "rejected", reason: "failed" }) as const).then((result) => {
      if (!isCurrent) return;
      if (result.status === "loaded") {
        setLoaded({ shownRef: ref, history: result.history, loadedAt: Date.now() });
        setProblem(undefined);
      } else if (result.reason === "unknown-branch") setRef(null);
      else setProblem(result.reason);
    });
    return () => {
      isCurrent = false;
    };
  }, [projectId, repositoryId, ref, hidesRemotes, limit, version]);

  useEffect(() => {
    let isCurrent = true;
    setIsFetching(true);
    setFetchFailed(false);
    void window.octave.commits.fetch(projectId, repositoryId).catch(() => ({ status: "rejected", reason: "failed" }) as const).then((result) => {
      if (!isCurrent) return;
      setIsFetching(false);
      setFetchFailed(result.status === "rejected" && result.reason !== "no-remote");
      // Also after a failure, because another remote can have answered.
      setVersion((previous) => previous + 1);
    });
    return () => {
      isCurrent = false;
    };
  }, [projectId, repositoryId, fetchCount]);

  return {
    ...loaded,
    problem,
    ref,
    isFetching,
    fetchFailed,
    /** A new question starts again from the newest commits. */
    choose: (next: string | null) => {
      setRef(next);
      setLimit(commitPage);
    },
    loadMore: () => setLimit((previous) => previous + commitPage),
    fetch: () => setFetchCount((previous) => previous + 1),
  };
}
