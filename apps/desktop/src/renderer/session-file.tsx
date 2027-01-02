import type { SessionFile } from "@octave/contracts";
import { useEffect, useRef, useState } from "react";
import { Icon } from "./controls.tsx";
import { useDownload } from "./downloads.ts";
import { Retry } from "./files/runner-problem.tsx";
import { Button } from "./ui/button.tsx";

export function Download({ file }: { file: SessionFile }) {
  return <FileActions file={file} canDownload />;
}

interface FileActionsProps {
  file: SessionFile;
  canReveal?: boolean;
  canDownload?: boolean;
  /** It can take long and fail on its way. A `DownloadProblem` elsewhere then says why. */
  isOnRunner?: boolean;
}

/** What a person can do with a file that is open. Both buttons report in one place. */
export function FileActions({ file, canReveal = false, canDownload = false, isOnRunner = false }: FileActionsProps) {
  const name = file.type === "attachment.load" ? file.name : file.path.split("/").at(-1);
  const [problem, setProblem] = useState("");
  const download = useDownload(file);
  const isSaving = download.state?.status === "saving";
  async function reveal() {
    setProblem("");
    const result = await window.octave.sessionFile(file, "reveal").catch(() => ({ error: "Finder could not be opened." }));
    if ("error" in result) setProblem(result.error);
  }
  const downloaded = { saving: isOnRunner ? "Saving" : "", saved: "Saved", failed: download.state?.status === "failed" && !isOnRunner ? download.state.error : "", none: "" }[download.state?.status ?? "none"];
  const status = problem || downloaded;
  return <>
    {status && <span className="download-status" role="status">{status}</span>}
    {canReveal && (
      <Button className="download" type="button" aria-label="Show in Finder" title="Show in Finder" disabled={isSaving} onClick={reveal}>
        <Icon name="folder" />
      </Button>
    )}
    {isSaving && isOnRunner && <Button className="cancel-download" type="button" aria-label={`Cancel the download of ${name}`} onClick={download.cancel}>Cancel</Button>}
    {canDownload && (
      <Button className="download" type="button" aria-label={`Download ${name}`} title={`Download ${name}`} isWorking={isSaving} onClick={() => {
        setProblem("");
        return download.start();
      }}>
        <Icon name="download" />
      </Button>
    )}
  </>;
}

/** Why a file of a runner was not saved. What is open stays as it is. */
export function DownloadProblem({ file }: { file: SessionFile }) {
  const { state, start } = useDownload(file);
  if (state?.status !== "failed") return null;
  return (
    <div className="download-problem" role="alert">
      <span>{state.error}</span>
      <Button className="outline" type="button" onClick={start}>Try again</Button>
    </div>
  );
}

const unplayable = "Playback unavailable. Download the original to try another player.";

export function Video({ file, isOnRunner = false }: { file: SessionFile; isOnRunner?: boolean }) {
  const player = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  /** Why the runner gives nothing. Without it, another try would end the same way. */
  const [problem, setProblem] = useState<string>();
  const reached = useRef(0);
  useEffect(() => {
    if (failed) return;
    const video = player.current!;
    let current = true;
    void window.octave.sessionFile(file, "video").then(result => {
      if (!current) return;
      if ("url" in result) video.src = result.url;
      else fail("error" in result ? result.error : undefined);
    }).catch(() => { if (current) fail(); });
    return () => {
      current = false;
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [file, failed]);

  function fail(reason?: string) {
    setProblem(isOnRunner ? reason : undefined);
    setFailed(true);
  }

  async function stop(video: HTMLVideoElement) {
    if (!isOnRunner) return fail();
    reached.current = video.currentTime;
    const now = await window.octave.sessionFile(file, "video").catch(() => undefined);
    fail(now && "error" in now ? now.error : undefined);
  }

  if (failed) return problem ? <Retry text={problem} onRetry={() => setFailed(false)} /> : <p>{unplayable}</p>;
  return (
    <video ref={player} controls controlsList="nodownload" preload="metadata"
      onLoadedMetadata={({ currentTarget }) => { if (reached.current > 0) currentTarget.currentTime = reached.current; }}
      onError={({ currentTarget }) => void stop(currentTarget)} />
  );
}
