import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { formatPrice, formatShortTokens, formatShortUsd } from "../usage-text.ts";
import type { Chart, Total } from "./data.ts";
import { duration, easeOut, play } from "./tween.tsx";
import { noCost, noTokens, shortDate, span } from "./words.ts";

type Bar = Chart["bars"][number];

/** How much of a column the highest bar takes, in percent. Its two values stand above it. */
const tallest = 69;

function describe(total: Total) {
  if (!total.runs) return "No history";
  return [
    total.tokens === null ? "Token count unknown" : `${formatShortTokens(total.tokens)} tokens`,
    total.cost === null ? "Price unavailable" : formatPrice({ lowUsd: total.low, highUsd: total.high }),
    ...(total.isCostPartial ? ["Partial data"] : []),
  ].join(" · ");
}

interface PlotProps {
  chart: Chart;
  annual: boolean;
  colorOf: (projectId: string) => string;
  /** Another period was chosen. These bars shrink, and then `onGone` brings the next ones. */
  isLeaving: boolean;
  onGone: () => void;
  active: number | undefined;
  pinned: number | undefined;
  onPreview: (index: number | undefined) => void;
  onPin: (index: number | undefined) => void;
}

/** One stack for each day, week or month. All rows have the same scale. */
export function Plot({ chart: { bars, projects }, annual, colorOf, isLeaving, onGone, active, pinned, onPreview, onPin }: PlotProps) {
  const plot = useRef<HTMLDivElement>(null);
  const scale = useRef(1);
  const maximum = Math.max(...bars.map(({ total }) => total.tokens ?? 0)) || 1;

  function draw() {
    const grown = scale.current;
    plot.current!.style.setProperty("--grown", String(grown));
    for (const [index, { total }] of bars.entries()) {
      const column = plot.current!.children[index]!;
      column.querySelector("b")!.textContent = total.tokens === null ? noTokens(total) : formatShortTokens(total.tokens * grown);
      column.querySelector("small")!.textContent = total.cost === null ? total.runs ? noCost(total) : "" : formatShortUsd(total.cost * grown);
    }
  }
  const latest = useRef({ draw, onGone });
  useLayoutEffect(() => {
    latest.current = { draw, onGone };
    draw();
  });
  useLayoutEffect(() => {
    const from = scale.current;
    if (!isLeaving && from === 1) return;
    return play(isLeaving ? duration * 0.75 : duration, (progress) => {
      scale.current = isLeaving ? from * (1 - progress ** 2) : from + (1 - from) * easeOut(progress);
      latest.current.draw();
    }, () => { if (isLeaving) latest.current.onGone(); });
  }, [isLeaving]);

  function move(index: number) {
    const next = Math.min(bars.length - 1, Math.max(0, index));
    plot.current!.querySelectorAll("button")[next]!.focus();
    if (pinned !== undefined) onPin(next);
  }
  const label = (bar: Bar) => (annual ? shortDate(bar.start, { month: true }) + (bar.partial ? "*" : "") : shortDate(bar.start));

  return (
    <div
      className="plot" ref={plot} data-count={bars.length} role="group" aria-label="Usage over time" aria-busy={isLeaving}
      onMouseLeave={() => onPreview(undefined)}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) onPreview(undefined); }}
    >
      {bars.map((bar, index) => (
        <button
          key={index} type="button" aria-pressed={index === pinned} data-active={index === active || undefined}
          // The arrow keys reach the others.
          tabIndex={index === (active ?? bars.length - 1) ? 0 : -1}
          aria-label={`${span(bar.start, bar.end)}${bar.partial ? " · Month to date" : ""} · ${describe(bar.total)}`}
          onMouseEnter={() => onPreview(index)}
          onFocus={() => onPreview(index)}
          onClick={() => onPin(index === pinned ? undefined : index)}
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            move(index + (event.key === "ArrowLeft" ? -1 : 1));
          }}
        >
          <b />
          <small />
          {/* The first project is at the bottom. */}
          {projects.map(({ id }, stack) => {
            const { tokens } = bar.segments[stack]!;
            return !!tokens && <i key={id} style={{ "--part": `${tallest * tokens / maximum}%`, background: colorOf(id) } as CSSProperties} />;
          }).reverse()}
          <span>{label(bar)}</span>
        </button>
      ))}
    </div>
  );
}
