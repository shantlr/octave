import type { UsagePoint } from "@octave/contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { WorkspaceData } from "./workspace-state.ts";
import { trackedAgents, useQuotaTime } from "./subscriptions.tsx";
import { summarizeQuota } from "./quota-text.ts";
import { Checkbox } from "./controls.tsx";
import { Select } from "./select.tsx";
import { formatPrice, formatUsd } from "./usage-text.ts";
import { calendarDate, chart, groupKey, identify, intervals, periods, rank, summarize, type Group, type Period } from "./usage-data.ts";
import "./usage-dashboard.css";

type Total = ReturnType<typeof summarize>;
type Props = { workspace: WorkspaceData };
const color = (i: number) => ["#6955c6", "#db8059"][i] ?? `hsl(${(164 + 137 * (i - 2)) % 360} 44% 42%)`;
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const spread = (t: Total) => t.known ? formatPrice({ lowUsd: t.low, highUsd: t.high }) : "Price unavailable";
const date = (ms: number, year = false, month = false) => new Date(ms).toLocaleDateString("en-US", {
  timeZone: "UTC", month: "short", ...(!month && { day: "numeric" }), ...(year && { year: "numeric" }),
});
const span = (start: number, end: number) => end - start === 86400000 ? date(start, true) : date(start, new Date(start).getUTCFullYear() !== new Date(end - 1).getUTCFullYear()) + " – " + date(end - 1, true);

function Range({ of }: { of: Total }) {
  return <em>{spread(of)}</em>;
}

function Rail({ percent, index }: { percent: number; index: number }) {
  return <div className="rail"><div style={{ width: percent + "%", background: color(index) }} /></div>;
}

function Limits({ workspace, now }: Props & { now: number }) {
  const agents = trackedAgents(workspace.catalog, workspace.quotas).sort((a, b) => Number(b.id === "codex") - Number(a.id === "codex"));
  const readings = agents.map(agent => summarizeQuota(workspace.quotas.find(q => q.backendId === agent.id), now));
  const common = readings.every(r => r.updated === readings[0]?.updated) && readings[0]?.updated;
  return <>
    <div className="row stamp"><h2>Current subscription limits</h2><small>{common}</small></div>
    {!agents.length && <small>Subscription readings unavailable</small>}
    <div className="plans">{agents.map((agent, i) => {
      const { left, percent, selected, updated, note } = readings[i]!;
      return <section key={agent.id}>
        <div className="row"><b><i className="dot" style={{ background: color(i) }} />{agent.id === "claude-code" ? "Claude" : agent.name}</b>
          <b>{left === null ? note.includes("Last known") ? "Stale" : "Unavailable" : percent + " left"}</b></div>
        <Rail percent={left ?? 0} index={i} />
        <div className="row"><small>{selected?.label === "5 hours" ? "5-hour limit" : selected?.label === "Weekly" ? "Weekly limit" : selected?.label ?? note}</small><small>{selected?.reset}</small></div>
        {!common && <small>{updated}</small>}
      </section>;
    })}</div>
  </>;
}

export function UsageDashboard({ workspace }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [history, setHistory] = useState<UsagePoint[] | null>();
  const [attempt, retry] = useState(0);
  const now = useQuotaTime();
  useEffect(() => {
    heading.current?.focus();
    let active = true;
    void window.octave.usageHistory().then(data => { if (active) setHistory(data); }, () => { if (active) setHistory(null); });
    return () => { active = false; };
  }, [attempt]);
  return <main className="usage-dashboard"><div>
    <small>All projects</small><h1 tabIndex={-1} ref={heading}>Agent usage</h1>
    <Limits workspace={workspace} now={now} />
    {history === undefined ? <p>Loading usage…</p> : history === null ?
      <p role="alert">Usage history could not be loaded. <button onClick={() => { setHistory(undefined); retry(attempt + 1); }}>Retry</button></p> :
      <History history={history} workspace={workspace} today={calendarDate(now)} />}
  </div></main>;
}

function History({ history, workspace, today }: Props & { history: UsagePoint[]; today: number }) {
  const [period, setPeriod] = useState<Period>("30 days");
  const [page, setPage] = useState(0);
  const [cost, setCost] = useState(false);
  const [compare, setCompare] = useState(true);
  const [group, setGroup] = useState<Group>("agent");
  const [selected, select] = useState<number>();
  const [preview, inspect] = useState<number>();
  const rows = useMemo(() => identify(history, workspace), [history, workspace]);
  const data = useMemo(() => chart(rows, intervals(today, period, page), group, cost), [rows, today, period, page, group, cost]);
  const { bars, total, previous, current, groups } = data;
  const first = bars[0]!, last = bars.at(-1)!;
  const annual = period === "1 year";
  const peak = bars.reduce((best, bar) => bar.total.known && (!best.total.known || bar.total.value > best.total.value) ? bar : best);
  const maximum = Math.max(...bars.map(b => Math.max(b.total.value, compare ? b.previous.value : 0))) || 1;
  const active = selected === undefined ? undefined : bars[selected];
  const detail = preview === undefined ? active ?? peak : bars[preview]!;
  const missing = history.length - rows.length;
  const format = (n: number) => cost ? formatUsd(n) : compact.format(n);
  const value = (t: Total) => !t.count ? "No history" : !t.known ? "—" : format(t.value);
  const change = (a: Total, b: Total) => !a.count ? "No history" : missing || a.partial || b.partial ? "Partial data" : !b.count ? "No history" : !b.value ? "No baseline" :
    (a.value > b.value ? "+" : "") + Math.round(100 * (a.value / b.value - 1)) + "%";
  const label = (bar: typeof first) => span(bar.start, bar.end) + (bar.partial ? " · Month to date" : "");
  /** A total in the parts stands for its price range. */
  const describe = ({ total, previous, segments, ...bar }: typeof first) => {
    const text = [
      ...groups.map((g, i) => g.label + " " + (segments[i]!.count ? value(segments[i]!) : format(0))),
      ...(total.partial && !compare ? ["Partial data"] : []),
      ...(compare ? ["Prior " + span(bar.prior, bar.priorEnd) + " · " + value(previous)] : []),
    ].join(" · ");
    return [
      ...(cost ? [total, text && " · "] : []),
      text,
      ...(compare && cost && previous.count ? [" (", previous, ")"] : []),
      compare && previous.count && total.count ? " · " + change(total, previous) : "",
    ];
  };
  function navigate(next: Period, index: number) {
    setPeriod(next);
    setPage(index);
    select(undefined);
    inspect(undefined);
  }
  return <>
    <div className="row stamp">
      <div className="row">
        <button aria-label="Previous period" onClick={() => navigate(period, page + 1)}>←</button>
        <b>{annual ? date(first.start, true, true) + " – " + date(last.start, true, true) : span(first.start, last.end)}</b>
        <button aria-label="Next period" disabled={!page} onClick={() => navigate(period, page - 1)}>→</button>
      </div>
      <nav aria-label="Time range">{periods.map(p => <button key={p} aria-pressed={p === period} onClick={() => navigate(p, 0)}>{p}</button>)}</nav>
    </div>
    <section aria-label="Usage chart">
      <div className="row">
        <nav className="metric" aria-label="Metric">{["Tokens", "Est. API cost"].map((name, i) =>
          <button key={name} aria-pressed={cost === !!i} onClick={() => setCost(!!i)}>{name}</button>)}</nav>
        <div className="row">Group by <Select compact={{}} label="Group by" value={group} onChange={v => setGroup(v as Group)}
          options={[{ value: "agent", label: "Agent" }, { value: "project", label: "Project" }, { value: "type", label: "Session type" }]} /></div>
        <label><Checkbox checked={compare} onChange={e => setCompare(e.target.checked)} /> Compare previous period</label>
      </div>
      <small className="coverage-note">
        {cost && <>Estimated API cost in USD · Midpoints shown, not actual charges. {!!total.count && <><Range of={total} />{missing && !last.partial ? " · " : ". "}</>}</>}
        {last.partial && <>* {date(last.start, false, true)} to date through {date(last.end - 1)}. </>}
        {!!missing && <>{missing} undated runs excluded. </>}
        {!history.length ? "No live usage history." : !total.count ? "No recorded runs in this period." :
          total.partial ? cost ? "Partial pricing. Unpriced usage excluded." : "Partial reports. Some token counts are missing." :
          !total.value ? "Zero usage reported." : ""}
      </small>
      <div className="stats">
        <div><small>{cost ? "Est. API cost" : "Reported tokens"}</small><strong>{total.count ? value(total) : "—"}</strong></div>
        <div><small>Daily average</small><strong>{total.known ? format(total.value / data.days) : "—"}</strong></div>
        <div><small>Peak{annual ? " month" : period === "12 weeks" ? " week" : ""} · {date(peak.start, false, annual)}</small><strong>{total.known ? value(peak.total) : "—"}</strong></div>
        {compare && <div><small>vs. prior {annual ? "year" : period}</small><strong>{change(total, previous)}</strong></div>}
      </div>
      <div className="legend">{groups.map((g, i) => <span key={g.id}><i className="dot" style={{ background: color(i) }} />{g.label}　<b>{value(g.total)}</b></span>)}
        {compare && <span>┄┄ Prior total · {span(first.prior, last.priorEnd)} · {value(previous)}{cost && !!previous.count && <> (<Range of={previous} />)</>}</span>}
      </div>
      <div className="plot">{bars.map((bar, i) => <button key={bar.start} aria-pressed={bar === active}
        aria-label={label(bar) + " · " + value(bar.total) + " · " + describe(bar).map(part => typeof part === "string" ? part : spread(part)).join("")}
        onMouseEnter={() => inspect(i)} onMouseLeave={() => inspect(undefined)} onFocus={() => inspect(i)} onBlur={() => inspect(undefined)}
        onClick={() => select(selected === i ? undefined : i)}
        onKeyDown={e => {
          if (e.key === "Escape") select(undefined);
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          e.currentTarget.parentElement?.querySelectorAll("button")[(i + (e.key === "ArrowLeft" ? -1 : 1) + bars.length) % bars.length]?.focus();
        }}>
        {bars.length === 7 && !!bar.total.known && !compare && <b>{value(bar.total)}</b>}
        {bar.segments.map((segment, j) => segment.value > 0 && <i key={groups[j]!.id} style={{ background: color(j), height: 80 * segment.value / maximum + "%" }} />).reverse()}
        <span>{annual ? date(bar.start, false, true) + (bar.partial ? "*" : "") : bars.length === 7 ? new Date(bar.start).getUTCDate() : i % (bars.length === 30 ? 5 : 3) === 1 ? date(bar.start) : ""}</span>
      </button>)}
        {compare && !!previous.known && <svg aria-hidden viewBox="0 0 1000 200" preserveAspectRatio="none"><polyline fill="none" stroke="#262342" strokeDasharray="5 4" strokeWidth="2" vectorEffect="non-scaling-stroke"
          points={bars.map((b, i) => ((i + .5) * 1000 / bars.length) + "," + (199 - 160 * b.previous.value / maximum)).join(" ")} /></svg>}
      </div>
      <div className="detail"><b>{label(detail)} · {value(detail.total)}</b><span>{describe(detail).map((part, i) => typeof part === "string" ? part : <Range key={i} of={part} />)}</span></div>
      <small>Select a bar to rank its sessions. Use ← and → to move between bars.</small>
    </section>
    <section className="sessions" aria-label="Session ranking">
      <div className="row"><h2>Sessions · {active ? label(active) : "Full range"} · {value(active?.total ?? total)}</h2>
        {active && <button onClick={() => select(undefined)}>Full range</button>}</div>
      <Ranking key={[period, page, selected, cost].join()} rows={active?.items ?? current} cost={cost} groups={groups} group={group} />
    </section>
  </>;
}

type Data = ReturnType<typeof chart>;
const batch = 10;

function Ranking({ rows, cost, groups, group }: { rows: Data["current"]; cost: boolean; groups: Data["groups"]; group: Group }) {
  const list = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState(batch);
  const sessions = useMemo(() => rank(rows, cost), [rows, cost]);
  const sum = summarize(rows, cost).value;
  if (!rows.length) return <p>No sessions recorded.</p>;
  const shown = Math.min(limit, sessions.length);
  function more(byKeyboard: boolean) {
    flushSync(() => setLimit(shown + batch));
    if (byKeyboard) list.current!.querySelectorAll("summary")[shown]!.focus();
  }
  return <><div ref={list}>{sessions.slice(0, shown).map(({ id, items, total }) => {
    const row = items[0]!;
    const share = 100 * total.value / (sum || 1);
    const count = (key: "input" | "cacheRead" | "cacheWrite" | "output") => {
      const counts = items.flatMap(item => item[key] ?? []);
      return counts.length ? counts.reduce((a, b) => a + b, 0).toLocaleString("en-US") : "—";
    };
    return <details key={id}><summary>
      <div className="row"><b>{row.title}</b><div>{total.known ? <>{cost ? formatUsd(total.value) : compact.format(total.tokens)} <span>{Math.round(share)}%</span></> : cost ? "Price unavailable" : "Token count unknown"}</div></div>
      <small>{row.project} · {row.type} · {[...new Set(items.map(item => item.agent))].join(", ")}{total.partial && " · Partial data"}</small>
      <Rail percent={share} index={groups.findIndex(g => g.id === groupKey(row, group))} />
    </summary>
      <p>{cost && <><Range of={total} /> · Midpoint {total.known ? formatUsd(total.value) : "—"}<br /></>}
        {items.some(item => item.totalTokens !== null) ? total.tokens.toLocaleString("en-US") + " tokens" : "Token count unknown"}<br />
        Input {count("input")}　Cache read {count("cacheRead")}　Cache write {count("cacheWrite")}　Output {count("output")}</p>
    </details>;
  })}</div>
    <footer><span role="status">{shown} of {sessions.length} {sessions.length === 1 ? "session" : "sessions"}</span>
      {shown < sessions.length && <button onClick={e => more(!e.detail)}>Show {Math.min(batch, sessions.length - shown)} more</button>}</footer>
  </>;
}
