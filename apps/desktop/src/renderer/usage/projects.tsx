import { useState } from "react";
import { sessionTypes, shareOf, type breakdown, type Total } from "./data.ts";
import { CostFigure, Figure, TokenFigure } from "./tween.tsx";
import { noCost, noTokens } from "./words.ts";

const percent = (value: number) => `${Math.round(value)}%`;

function Amounts({ of, label }: { of: Total; label: string }) {
  return <td data-label={label}><b><TokenFigure value={of.tokens} otherwise={noTokens(of)} /></b><small><CostFigure value={of.cost} otherwise={of.runs ? noCost(of) : "\u00a0"} /></small></td>;
}

/** Every project of the period, always in the same order, as a ring and as a table. */
export function ProjectComparison({ parts: { projects, types, total }, colorOf }: { parts: ReturnType<typeof breakdown>; colorOf: (id: string) => string }) {
  const [hot, setHot] = useState<string>();
  const link = (id: string) => ({ "data-hot": id === hot || undefined, onMouseEnter: () => setHot(id), onMouseLeave: () => setHot(undefined) });
  let end = 0;
  const arcs = projects.map(({ id, label, total: own }) => {
    const share = total.tokens ? 100 * (own.tokens ?? 0) / total.tokens : 0;
    const start = end;
    end += share;
    return { id, label, share, start, whole: shareOf(own, total) };
  }).sort((a, b) => a.id.localeCompare(b.id)); // A node that moves in the document would lose its transition.
  return (
    <section className="projects" aria-label="Project comparison">
      <div className="donut">
        <svg viewBox="0 0 100 100" aria-hidden="true">
          <circle className="track" cx="50" cy="50" r="41" />
          {arcs.map(({ id, label, share, start, whole }) => (
            <circle key={id} {...link(id)} cx="50" cy="50" r="41" pathLength="100" stroke={colorOf(id)} style={{ strokeDasharray: `${share} 100`, strokeDashoffset: -start }}>
              <title>{`${label} · ${whole ?? 0}%`}</title>
            </circle>
          ))}
        </svg>
        <div><b><TokenFigure value={total.tokens} otherwise={noTokens(total)} /></b><small>Tokens</small></div>
      </div>
      <table>
        <thead><tr><th>Project</th>{sessionTypes.map((type) => <th key={type}>{type}</th>)}<th>Total</th><th>Token share</th></tr></thead>
        <tbody>{projects.map(({ id, label, total: own, types: split }) => (
          <tr key={id} {...link(id)}>
            <th scope="row" title={label}><i className="dot" style={{ background: colorOf(id) }} />{label}</th>
            {sessionTypes.map((type, index) => <Amounts key={type} of={split[index]!} label={type} />)}
            <Amounts of={own} label="Total" />
            <td data-label="Token share"><Figure value={shareOf(own, total)} format={percent} /></td>
          </tr>
        ))}</tbody>
        <tfoot><tr>
          <th scope="row">All projects</th>
          {sessionTypes.map((type, index) => <Amounts key={type} of={types[index]!} label={type} />)}
          <Amounts of={total} label="Total" />
          <td data-label="Token share"><Figure value={total.tokens ? 100 : null} format={percent} /></td>
        </tr></tfoot>
      </table>
    </section>
  );
}
