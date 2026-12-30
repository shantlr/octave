import { isLive, type Run } from "@octave/contracts";
import { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { Popover } from "../ui/popover.tsx";
import "./run-duration.css";

const labels = {
  streaming: "Running",
  waiting: "Waiting for your answer",
  stopping: "Stopping",
  completed: "Completed",
  cancelled: "Stopped",
  failed: "Failed",
  interrupted: "Interrupted",
};

function time(ms: number) {
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function RunDuration({ run }: { run: Run }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now);
  const live = isLive(run.status);
  const { started, ended } = run.timing ?? {};
  useEffect(() => {
    if (!live || started === undefined) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live, started]);

  const until = live ? now : ended;
  if (started === undefined || until === undefined || !Number.isSafeInteger(started) || !Number.isSafeInteger(until) || started <= 0 || until < started) return null;
  const seconds = Math.floor((until - started) / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const elapsed = `${hours ? hours + "h " : ""}${seconds >= 60 ? minutes + "m " : ""}${seconds % 60}s`;
  return <>
    <button className="run-duration" popoverTarget={id} aria-expanded={open} aria-label={`Elapsed time ${elapsed}, show details`}>{elapsed}</button>
    {createPortal(
      <Popover id={id} className="popover run-timing" role="dialog" aria-label="Timing details" onBeforeToggle={({ newState }) => setOpen(newState === "open")}>
        {open && <>
          <strong>{labels[run.status]}</strong>
          <div>Started<span>{time(started)}</span></div>
          {!live && <div>Ended<span>{time(until)}</span></div>}
          <div>Elapsed<span>{elapsed}</span></div>
          <small>Includes time waiting for your input.</small>
        </>}
      </Popover>, document.body)}
  </>;
}
