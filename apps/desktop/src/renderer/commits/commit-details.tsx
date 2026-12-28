import type { Commit, CommitFiles } from "@octave/contracts";
import { useEffect, useState } from "react";
import { agoText, exactTime } from "./commit-text.ts";

export function CommitDetails({ projectId, repositoryId, commit, now }: { projectId: string; repositoryId: string; commit: Commit; now: number }) {
  const { hash, shortHash, subject, author, at, shortParents } = commit;
  const [loaded, setLoaded] = useState<{ hash: string; files: CommitFiles | undefined }>();
  useEffect(() => {
    let isCurrent = true;
    void window.octave.commits.files(projectId, repositoryId, hash).catch(() => undefined).then((result) => {
      if (isCurrent) setLoaded({ hash, files: result?.status === "loaded" ? result.files : undefined });
    });
    return () => {
      isCurrent = false;
    };
  }, [projectId, repositoryId, hash]);
  const files = loaded?.hash === hash ? loaded.files : undefined;

  return (
    <>
      <small>Commit details</small>
      <h3>{subject || "No message"}</h3>
      <code title={hash}>{shortHash}</code>
      <h4>Author</h4>
      <span>{author} · <time dateTime={new Date(at).toISOString()} title={exactTime(at)}>{agoText(at, now)}</time></span>
      <h4>Changed files</h4>
      {files?.paths.map((path) => <code key={path}>{path}</code>)}
      {files && files.omitted > 0 && <small>and {files.omitted} more</small>}
      {files?.paths.length === 0 && <small>None</small>}
      {!files && <small>{loaded?.hash === hash ? "Could not read the files." : "Loading…"}</small>}
      {shortParents.length > 0 && <h4>Parents</h4>}
      {shortParents.map((parent) => <code key={parent}>{parent}</code>)}
    </>
  );
}
