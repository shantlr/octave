import type { SessionFile } from "@octave/contracts";
import { useEffect, useRef, useState } from "react";
import { Icon } from "./controls.tsx";
import { Button } from "./ui/button.tsx";

export function Download({ file }: { file: SessionFile }) {
  return <FileActions file={file} canDownload />;
}

/** What a person can do with a file that is open. Both buttons report in one place. */
export function FileActions({ file, canReveal = false, canDownload = false }: { file: SessionFile; canReveal?: boolean; canDownload?: boolean }) {
  const name = file.type === "attachment.load" ? file.name : file.path.split("/").at(-1);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  async function run(action: "download" | "reveal", failure: string) {
    setStatus("");
    setBusy(true);
    try {
      const result = await window.octave.sessionFile(file, action);
      setStatus("error" in result ? result.error : "saved" in result && result.saved ? "Saved" : "");
    } catch {
      setStatus(failure);
    } finally {
      setBusy(false);
    }
  }
  return <>
    {status && <span className="download-status" role="status">{status}</span>}
    {canReveal && (
      <Button className="download" type="button" aria-label="Show in Finder" title="Show in Finder" disabled={busy} onClick={() => run("reveal", "Finder could not be opened.")}>
        <Icon name="folder" />
      </Button>
    )}
    {canDownload && (
      <Button className="download" type="button" aria-label={`Download ${name}`} title={`Download ${name}`} disabled={busy} onClick={() => run("download", "Could not save this file.")}>
        <Icon name="download" />
      </Button>
    )}
  </>;
}

export function Video({ file }: { file: SessionFile }) {
  const player = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const video = player.current!;
    let current = true;
    void window.octave.sessionFile(file, "video").then(result => {
      if (!current) return;
      if ("url" in result) video.src = result.url;
      else setFailed(true);
    }).catch(() => { if (current) setFailed(true); });
    return () => {
      current = false;
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [file]);
  return failed ? <p>Playback unavailable. Download the original to try another player.</p> :
    <video ref={player} controls controlsList="nodownload" preload="metadata" onError={() => setFailed(true)} />;
}
