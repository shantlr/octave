import type { RunningProcess } from "@octave/contracts";
import { useEffect, useState } from "react";
import { Dialog } from "../controls.tsx";
import { SubmitButton } from "../ui/submit-button.tsx";
import "./process-warning.css";

function duration(seconds: number | null) {
  if (seconds === null) return "";
  if (seconds < 1) return " · < 1s";
  if (seconds < 60) return ` · ${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? ` · ${minutes}m ${seconds % 60}s` : ` · ${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function tree(rows: RunningProcess[]) {
  const remaining = new Set(rows);
  const ordered: { row: RunningProcess; depth: number }[] = [];
  function visit(row: RunningProcess, depth: number) {
    if (!remaining.delete(row)) return;
    ordered.push({ row, depth });
    for (const child of remaining) if (child.parent === row.pid) visit(child, depth + 1);
  }
  for (const row of rows) if (!rows.some(({ pid }) => pid === row.parent)) visit(row, 0);
  for (const row of remaining) visit(row, 0);
  return ordered;
}

function ProcessTree({ rows }: { rows: RunningProcess[] }) {
  const ordered = tree(rows);
  const commands = ordered.filter(({ row }) => row.command);
  const folders = rows.filter(({ folder }) => folder);
  const shared = folders.length === rows.length && folders.every(({ folder }) => folder === rows[0]!.folder);
  return <>
    <div className="process-tree">
      <div className="process-line headings"><div>Process</div><div>CPU</div><div>Memory</div></div>
      {ordered.map(({ row, depth }) => (
        <div className="process-line" key={row.pid}>
          <div className="process-name" style={{ marginLeft: `min(${depth * 28}px, 40%)` }} data-child={depth > 0 || undefined}>
            <div className="process-icon">
              <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
                {row.name === "sleep" ? <><circle cx="10" cy="10" r="7" /><path d="M10 6v4l3 2" /></> : <path d="m4 5 5 5-5 5m6 0h6" />}
              </svg>
            </div>
            <div><b>{row.name}</b><small>PID {row.pid}{duration(row.seconds)}</small></div>
          </div>
          <strong>{row.cpu === null ? "—" : row.cpu.toFixed(1) + "%"}</strong>
          <div>{row.rssKiB === null ? "—" : (row.rssKiB / 1024).toFixed(1) + " MB"}</div>
        </div>
      ))}
    </div>
    {commands.map(({ row }) => <details open key={row.pid}>
      <summary>Bash command{commands.length > 1 && ` · PID ${row.pid}`}</summary>
      <code>{row.command}</code>
    </details>)}
    {folders.length > 0 && <details>
      <summary>{shared && rows.length > 1 ? "Shared working folder" : rows.length === 1 ? "Working folder" : "Working folders"}</summary>
      {(shared ? folders.slice(0, 1) : folders).map(row => <div className="process-folder" key={row.pid}>{!shared && `${row.name} (PID ${row.pid}) · `}{row.folder}</div>)}
    </details>}
  </>;
}

export function ProcessWarning({ id, disabled }: { id: string; disabled: boolean }) {
  const [rows, setRows] = useState<RunningProcess[] | null>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    let current = true;
    void window.octave.implementations.processes(id).catch(() => null).then(result => {
      if (current) setRows(result);
    });
    return () => { current = false; };
  }, [id]);

  async function check() {
    setBusy(true);
    const result = await window.octave.implementations.processes(id).catch(() => null);
    setRows(result);
    const added = result?.find(row => rows?.some(old => old.parent === row.parent && old.name === row.name) && !rows.some(old => old.pid === row.pid));
    const parent = result?.find(row => row.pid === added?.parent);
    setMessage(result ? "Checked just now." + (parent && added ? ` ${parent.name} started another ${added.name} process.` : "") : "");
    setBusy(false);
  }

  async function end() {
    setBusy(true);
    const result = await window.octave.implementations.decide(id, "end-processes").catch(() => undefined);
    setMessage(result?.status === "accepted" ? "Ending processes…" : "Could not end the processes. Check again.");
    setBusy(false);
  }

  if (rows?.length === 0) return null;
  const count = rows?.length ?? 0;
  const roots = rows?.filter(row => !rows.some(parent => parent.pid === row.parent));
  const root = roots?.length === 1 ? roots[0] : undefined;
  const title = rows === undefined ? "Checking running programs…" : rows === null ? "Octave can’t verify what’s running" :
    root ? `${root.name} is still running${duration(root.seconds)}` : `${count} processes are still running`;
  const reason = rows === null ? "Octave could not read the process list. Check again before continuing." :
    "The agent finished, but these programs could still change files. Octave will continue when they exit.";
  const retry = <button className="outline" type="button" disabled={busy || rows === undefined} onClick={() => void check()}>Check again</button>;
  const close = () => setOpen(false);
  return <section className="implementation-issue process-warning" aria-label="Running program warning">
    <strong>{title}</strong>
    <p>{reason}</p>
    <div className="answers">
      {rows && <button className="primary" type="button" onClick={() => setOpen(true)}>View {count} {count === 1 ? "process" : "processes"}</button>}
      {retry}
    </div>
    {message && <output>{message}</output>}
    {open && <Dialog label="Running processes" className="process-dialog" onClose={close}>
      <h2>Running processes</h2>
      {rows ? <>
        <p>{root && count === 2 ? `Ending ${root.name} also stops its child process.` : count === 1 ? "Ending this process also stops any children it starts." : "Octave will stop all listed processes and their descendants for this run."}</p>
        <ProcessTree rows={rows} />
      </> : <p>{title}. {reason}</p>}
      {message && <output>{message}</output>}
      <nav className="answers">
        <button type="button" className="outline" onClick={close}>Close</button>
        {retry}
        {rows && <SubmitButton type="button" disabled={disabled || busy} onClick={() => void end()}>
          {count === 1 ? "End process" : count === 2 ? "End both processes" : `End all ${count} processes`}
        </SubmitButton>}
      </nav>
    </Dialog>}
  </section>;
}
