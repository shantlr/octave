import type { UsagePoint } from "@octave/contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { summarizeQuota } from "../quota-text.ts";
import { trackedAgents, useQuotaTime } from "../subscriptions.tsx";
import { useShortcuts } from "../ui/keys.ts";
import { formatPrice, formatShortTokens, formatShortUsd } from "../usage-text.ts";
import type { WorkspaceData } from "../workspace-state.ts";
import { breakdown, byProject, calendarDate, chart, compare, identify, intervals, periods, rank, sessionTypes, shareOf, type Chart, type Period, type Row, type Total } from "./data.ts";
import { Plot } from "./plot.tsx";
import { ProjectComparison } from "./projects.tsx";
import { CostFigure, Figure, Share, TokenFigure } from "./tween.tsx";
import { agentColor, colorAt, formatChange, noCost, noTokens, sessionColor, shortDate, span } from "./words.ts";
import "./dashboard.css";

type Props = { workspace: WorkspaceData };

function Limits({ workspace, now }: Props & { now: number }) {
  const agents = trackedAgents(workspace.catalog, workspace.quotas).sort((a, b) => Number(b.id === "codex") - Number(a.id === "codex"));
  const readings = agents.map(agent => summarizeQuota(workspace.quotas.find(q => q.backendId === agent.id), now));
  const common = readings.every(r => r.updated === readings[0]?.updated) && readings[0]?.updated;
  return <>
    <div className="row title"><h2>Current subscription limits</h2><small>{common}</small></div>
    {!agents.length && <small>Subscription readings unavailable</small>}
    <div className="plans">{agents.map((agent, i) => {
      const { left, percent, selected, updated, note } = readings[i]!;
      return <section key={agent.id}>
        <div className="row"><b><i className="dot" style={{ background: agentColor(i) }} />{agent.id === "claude-code" ? "Claude" : agent.name}</b>
          <b>{left === null ? note.includes("Last known") ? "Stale" : "Unavailable" : percent + " left"}</b></div>
        <div className="rail"><div style={{ width: `${left ?? 0}%`, background: agentColor(i) }} /></div>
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
    {history === undefined ? <p>Loading usage…</p> : history === null ?
      <p role="alert">Usage history could not be loaded. <button onClick={() => { setHistory(undefined); retry(attempt + 1); }}>Retry</button></p> :
      <History history={history} workspace={workspace} today={calendarDate(now)} />}
    <Limits workspace={workspace} now={now} />
  </div></main>;
}

interface View {
  period: Period;
  page: number;
}

/** How far the list of sessions is unfolded. */
interface Unfolded {
  limit: number;
  open: ReadonlySet<string>;
}

const batch = 10;
const folded: Unfolded = { limit: batch, open: new Set() };

const pair = (total: Total) =>
  `${total.tokens === null ? noTokens(total) : formatShortTokens(total.tokens)} · ${total.cost === null ? noCost(total) : formatShortUsd(total.cost)}`;

function Change({ value }: { value: number | string }) {
  return typeof value === "number" ? <Figure value={value} format={formatChange} /> : value;
}

function History({ history, workspace, today }: Props & { history: UsagePoint[]; today: number }) {
  const [view, setView] = useState<View>({ period: "30 days", page: 0 });
  // The chart follows a little later, when its old bars are gone.
  const [drawn, setDrawn] = useState(view);
  const [pinned, setPinned] = useState<number>();
  const [previewed, setPreviewed] = useState<number>();
  const [unfolded, setUnfolded] = useState(folded);
  const [height, setHeight] = useState<number>();
  const content = useRef<HTMLDivElement>(null);

  const rows = useMemo(() => identify(history, workspace), [history, workspace]);
  // By all of history, so a project keeps its color in every period.
  const colors = useMemo(() => new Map(byProject(rows).map(({ id }, index) => [id, colorAt(index)])), [rows]);
  const colorOf = (id: string) => colors.get(id)!;
  const data = useMemo(() => chart(rows, intervals(today, view.period, view.page)), [rows, today, view]);
  const shown = useMemo(() => view === drawn ? data : chart(rows, intervals(today, drawn.period, drawn.page)), [data, rows, today, view, drawn]);

  const isLeaving = view !== drawn;
  const active = isLeaving ? undefined : pinned ?? previewed;
  const bar = active === undefined ? undefined : data.bars[active]!;
  const items = bar?.items ?? data.items;
  const parts = useMemo(() => breakdown(items, data), [items, data]);
  const undated = history.length - rows.length;

  const annual = view.period === "1 year";
  const first = data.bars[0]!, last = data.bars.at(-1)!;
  const { total } = data;
  const peak = data.bars.reduce((best, next) => (next.total.tokens ?? -1) > (best.total.tokens ?? -1) ? next : best);
  const unit = annual ? "month" : view.period === "12 weeks" ? "week" : "day";
  const prior = `prior ${annual ? "year" : view.period}`;
  const scope = !bar ? "Full range" : annual ? shortDate(bar.start, { year: true, month: true }) + (bar.partial ? " · Month to date" : "") :
    bar.days === 1 ? shortDate(bar.start) : `${shortDate(bar.start)} – ${shortDate(bar.end - 86_400_000)}`;
  const previous = bar?.previous ?? data.previous;
  const change = (metric: "tokens" | "cost", now: Total, before: Total) => compare(metric, now, before, undated > 0);

  const scopeChange = { tokens: change("tokens", parts.total, previous), cost: change("cost", parts.total, previous) };

  /** A shorter list of sessions must not scroll the chart away from the pointer. */
  function hold() {
    if (active === undefined) setHeight(content.current!.offsetHeight);
  }
  function preview(index: number | undefined) {
    if (isLeaving || pinned !== undefined) return;
    if (index !== undefined) hold();
    setPreviewed(index);
  }
  function pin(index: number | undefined) {
    if (isLeaving) return;
    if (index !== undefined) hold();
    setPinned(index);
    setPreviewed(undefined);
    setUnfolded(folded);
  }
  function navigate(period: Period, page: number) {
    if (period === view.period && page === view.page) return;
    const isBack = period === drawn.period && page === drawn.page;
    setView(isBack ? drawn : { period, page });
    setPinned(undefined);
    setPreviewed(undefined);
    setUnfolded(folded);
  }
  useShortcuts("workspace", pinned === undefined ? [] : [{ key: "Escape", run: () => pin(undefined) }]);

  const warnings = [
    ...(undated ? [`${undated} undated ${undated === 1 ? "run" : "runs"} excluded.`] : []),
    ...(!history.length ? ["No live usage history."] : !total.runs ? ["No recorded runs in this period."] : [
      ...(total.isPartial ? ["Partial reports. Some token counts are missing."] : total.tokens === 0 ? ["Zero usage reported."] : []),
      ...(total.isCostPartial ? ["Partial pricing. Unpriced usage excluded."] : []),
    ]),
  ];

  return <div ref={content} style={{ minHeight: active === undefined ? undefined : height }}>
    <div className="row range">
      <div className="row">
        <button aria-label="Previous period" onClick={() => navigate(view.period, view.page + 1)}>←</button>
        <b>{annual ? `${shortDate(first.start, { year: true, month: true })} – ${shortDate(last.start, { year: true, month: true })}` : span(first.start, last.end)}</b>
        <button aria-label="Next period" disabled={!view.page} onClick={() => navigate(view.period, view.page - 1)}>→</button>
      </div>
      <nav aria-label="Time range">{periods.map(p => <button key={p} aria-pressed={p === view.period} onClick={() => navigate(p, 0)}>{p}</button>)}</nav>
    </div>

    <section className="overview" aria-label="Usage chart">
      <div className="totals">
        <div><small>Reported tokens</small><strong><TokenFigure value={total.tokens} otherwise={noTokens(total)} /></strong>
          <small>vs. {prior} · <Change value={change("tokens", total, data.previous)} /></small></div>
        <div><small>Est. API cost</small><strong><CostFigure value={total.cost} otherwise={noCost(total)} /></strong>
          <small>vs. {prior} · <Change value={change("cost", total, data.previous)} /></small></div>
        <div><small>Daily average</small><strong><TokenFigure value={total.tokens === null ? null : total.tokens / data.days} /></strong>
          <small><CostFigure value={total.cost === null ? null : total.cost / data.days} otherwise={noCost(total)} /></small></div>
        <div><small>Peak {unit}{total.tokens !== null && ` · ${shortDate(peak.start, { month: annual })}`}</small><strong><TokenFigure value={total.tokens === null ? null : peak.total.tokens} /></strong>
          <small><CostFigure value={total.tokens === null ? null : peak.total.cost} otherwise={noCost(total)} /></small></div>
      </div>
      {!!warnings.length && <small className="warning">{warnings.join(" ")}</small>}
      <div className="row">
        <h2>{annual ? "Monthly" : view.period === "12 weeks" ? "Weekly" : "Daily"} usage</h2>
        <div className="legend">{data.projects.map(({ id, label }) => <span key={id}><i className="dot" style={{ background: colorOf(id) }} />{label}</span>)}</div>
      </div>
      <Plot chart={shown} annual={drawn.period === "1 year"} colorOf={colorOf} isLeaving={isLeaving} onGone={() => setDrawn(view)}
        active={active} pinned={isLeaving ? undefined : pinned} onPreview={preview} onPin={pin} />
      <div className="row tools">
        <small>Hover or use ← → to preview a bar · Click to pin{last.partial && <> · * {shortDate(last.start, { month: true })} through {shortDate(last.end - 1)}</>}</small>
        {pinned !== undefined && <button className="clear" onClick={() => pin(undefined)}>Full range ×</button>}
      </div>
      <small>Costs are estimates at public API rates in USD. They show midpoints, not actual charges.</small>
    </section>

    <div className="row title">
      <h2>Usage breakdown</h2>
      <b className="scope">{scope} · {parts.total.runs ? <><TokenFigure value={parts.total.tokens} otherwise="Unknown tokens" /> · <CostFigure value={parts.total.cost} otherwise={noCost(parts.total)} /></> : "No history"}</b>
      <span className="announcement" role="status">{scope} · {parts.total.runs ? pair(parts.total) : "No history"}</span>
    </div>
    <small className="comparison">
      Prior {bar ? span(bar.prior, bar.priorEnd) : span(first.prior, last.priorEnd)} · {previous.runs ? pair(previous) : "No history"}
      {parts.total.runs > 0 && previous.runs > 0 && (scopeChange.tokens === scopeChange.cost && typeof scopeChange.cost === "string" ? <> · {scopeChange.cost}</> :
        <> · Tokens <Change value={scopeChange.tokens} /> · Cost <Change value={scopeChange.cost} /></>)}
      {parts.total.low !== parts.total.high && <> · Cost range <em>{formatPrice({ lowUsd: parts.total.low, highUsd: parts.total.high })}</em></>}
    </small>
    <section className="types" aria-label="Session types">
      {sessionTypes.map((type, index) => {
        const own = parts.types[index]!;
        return <Share key={type} label={type} percent={shareOf(own, parts.total)} color={sessionColor}>
          <b><TokenFigure value={own.tokens} otherwise={noTokens(own)} /> <small><CostFigure value={own.cost} otherwise={own.runs ? noCost(own) : ""} /></small></b>
        </Share>;
      })}
    </section>
    {data.projects.length > 0 && <>
      <ProjectComparison parts={parts} colorOf={colorOf} />
      <section aria-label="Agents">
        <h2>Agents</h2>
        <div className="agents">{parts.agents.map(({ id, label, total: own }, index) =>
          <Share key={id} label={label} percent={shareOf(own, parts.total)} color={agentColor(index)}>
            <span><TokenFigure value={own.tokens} otherwise={noTokens(own)} /> · <CostFigure value={own.cost} otherwise={noCost(own)} /></span>
          </Share>)}</div>
      </section>
    </>}
    <section className="ranking" aria-label="Session ranking">
      <h2>Sessions · {scope}</h2>
      {/* A preview ends before anyone can reach its list, so it leaves the other one as it was. */}
      <Ranking rows={items} unfolded={pinned === undefined && active !== undefined ? folded : unfolded} onUnfold={setUnfolded} />
    </section>
  </div>;
}

function Ranking({ rows, unfolded: { limit, open }, onUnfold }: { rows: Chart["items"]; unfolded: Unfolded; onUnfold: (next: Unfolded) => void }) {
  const list = useRef<HTMLDivElement>(null);
  const sessions = useMemo(() => rank(rows), [rows]);
  if (!rows.length) return <p>No sessions recorded.</p>;
  const shown = Math.min(limit, sessions.length);
  function more(byKeyboard: boolean) {
    flushSync(() => onUnfold({ limit: shown + batch, open }));
    if (byKeyboard) list.current!.querySelectorAll("summary")[shown]!.focus();
  }
  function toggle(id: string) {
    const next = new Set(open);
    if (!next.delete(id)) next.add(id);
    onUnfold({ limit, open: next });
  }
  return <><div ref={list}>{sessions.slice(0, shown).map(({ id, items, label, total }) => {
    const row = items[0]!;
    return <details key={id} open={open.has(id)}>
      <summary onClick={event => {
        event.preventDefault();
        toggle(id);
      }}>
        <div><b>{label}</b><small>{row.project} · {row.type} · {[...new Set(items.map(item => item.agent))].join(", ")}{total.isCostPartial && " · Partial data"}</small></div>
        <div><b><TokenFigure value={total.tokens} otherwise="Token count unknown" /></b><small><CostFigure value={total.cost} otherwise="Price unavailable" /></small></div>
      </summary>
      {open.has(id) && <Counts items={items} total={total} />}
    </details>;
  })}</div>
    <footer><span role="status">{shown} of {sessions.length} {sessions.length === 1 ? "session" : "sessions"}</span>
      {shown < sessions.length && <button onClick={e => more(!e.detail)}>Show {Math.min(batch, sessions.length - shown)} more</button>}</footer>
  </>;
}

function Counts({ items, total }: { items: readonly Row[]; total: Total }) {
  const count = (key: "input" | "cacheRead" | "cacheWrite" | "output") => {
    const counts = items.flatMap(item => item[key] ?? []);
    return counts.length ? counts.reduce((a, b) => a + b, 0).toLocaleString("en-US") : "—";
  };
  return <p>{total.cost !== null && <><em>{formatPrice({ lowUsd: total.low, highUsd: total.high })}</em><br /></>}
    {total.tokens === null ? "Token count unknown" : `${total.tokens.toLocaleString("en-US")} tokens`}<br />
    Input {count("input")}　Cache read {count("cacheRead")}　Cache write {count("cacheWrite")}　Output {count("output")}</p>;
}
