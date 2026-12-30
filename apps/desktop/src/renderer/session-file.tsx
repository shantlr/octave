import type { SessionFile } from "@octave/contracts";
import { useEffect, useRef, useState } from "react";
import { Icon } from "./controls.tsx";

export function Download({ file }: { file: SessionFile }) {
  const name = file.type === "attachment.load" ? file.name : file.path.split("/").at(-1);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    setStatus("");
    setBusy(true);
    try {
      const result = await window.octave.sessionFile(file, "download");
      setStatus("error" in result ? result.error : "saved" in result && result.saved ? "Saved" : "");
    } catch {
      setStatus("Could not save this file.");
    } finally {
      setBusy(false);
    }
  }
  return <>
    {status && <span className="download-status" role="status">{status}</span>}
    <button className="download" type="button" aria-label={`Download ${name}`} title={`Download ${name}`} disabled={busy} onClick={() => void save()}>
      <Icon name="download" />
    </button>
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
