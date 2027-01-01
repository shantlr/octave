import { Select } from "./select.tsx";
import { useState, type ReactNode } from "react";
import { nextOctieTime, validSchedule, type Schedule, type AgentDefault } from "@octave/contracts";
import { ModelChoice } from "./model-choice.tsx";
import type { WorkspaceData } from "./workspace-state.ts";

const presets = { "Every day": [1,2,3,4,5,6,0], Weekdays: [1,2,3,4,5], Weekends: [6,0], "Selected days": [] };
const days = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
function preset(s: Schedule) {
  return Object.entries(presets).find(([, list]) => list.length === s.days.length && list.every(d => s.days.includes(d)))?.[0] ?? "Selected days";
}
export function summary(s: Schedule) {
  const name = preset(s);
  return (name === "Selected days" ? s.days.map(d => days[d]).join(", ") : name) +
    (s.interval ? " · Every " + (s.interval === 30 ? "30 min" : s.interval / 60 + "h") + " · " + s.start + "–" + s.end : " at " + s.start);
}

export function ScheduleFields({ value, change }: { value: Schedule; change: (s: Schedule) => void }) {
  const [mode, setMode] = useState(preset(value));
  const update = (patch: Partial<Schedule>) => change({ ...value, ...patch });
  return <div className="oct-schedule">
    <strong>Days</strong>
    <div className="oct-row">{Object.entries(presets).map(([name, list]) =>
      <button type="button" key={name} aria-pressed={mode === name} onClick={() => {
        setMode(name);
        if (list.length) update({ days: list });
      }}>{name}</button>)}</div>
    {mode === "Selected days" && <div className="oct-row">{presets["Every day"].map(d =>
      <button type="button" key={d} aria-pressed={value.days.includes(d)} onClick={() => update({ days: value.days.includes(d) ? value.days.filter(day => day !== d) : [...value.days,d] })}>{days[d]}</button>)}</div>}
    <div className="oct-row">
      <Select label="Repeat" value={String(value.interval)} onChange={v => update({ interval: Number(v) as Schedule["interval"] })}
        options={[0,30,60,120,240,360].map(n => ({ value: String(n), label: !n ? "Once" : n === 30 ? "Every 30 minutes" : n === 60 ? "Every hour" : "Every " + n / 60 + " hours" }))}/>
      <label>{value.interval ? "From" : "At"}<input type="time" value={value.start} onChange={e => update({ start: e.target.value })}/></label>
      {!!value.interval && <label>Until<input type="time" value={value.end} onChange={e => update({ end: e.target.value })}/></label>}
    </div>
    <small>{validSchedule(value) ? "Next scheduled time · " + new Date(nextOctieTime(value,Date.now())).toLocaleString(undefined,
      { weekday:"short", month:"short", day:"numeric", hour:"2-digit", minute:"2-digit", timeZoneName:"short" }) : "Choose days and valid times with the end after the start."}</small>
  </div>;
}

export function Model({ workspace, value, change }: { workspace: WorkspaceData; value: AgentDefault; change: (v: AgentDefault) => void }) {
  return <div className="oct-model"><strong>Model</strong><div className="oct-row">
    <ModelChoice label="Octie model" catalog={workspace.catalog} pins={workspace.pinnedModels} value={value} onChange={change}/>
  </div></div>;
}

export function Split({ children, editor, initial = 43 }: { initial?: number; children: ReactNode; editor: ReactNode }) {
  const [width, setWidth] = useState(initial);
  return <div className="oct-split" style={{ gridTemplateColumns: "minmax(0,1fr) 5px minmax(315px," + width + "%)" }}>
    {children}
    <div role="separator" aria-label="Resize editor" aria-orientation="vertical" aria-valuenow={width} tabIndex={0}
      onKeyDown={e => {
        if (e.key === "ArrowLeft") setWidth(Math.min(65,width + 2));
        if (e.key === "ArrowRight") setWidth(Math.max(32,width - 2));
      }}
      onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={e => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const box = e.currentTarget.parentElement!.getBoundingClientRect();
        setWidth(Math.min(65, Math.max(32, (box.right - e.clientX) * 100 / box.width)));
      }}/>
    <div className="oct-pane">{editor}</div>
  </div>;
}
