import type { Commit, CommitBranch } from "@octave/contracts";
import { memo, useId, useMemo, type CSSProperties, type ReactNode } from "react";
import { Popover } from "../ui/popover.tsx";
import { exactTime, shortAge } from "./commit-text.ts";
import { layoutGraph, traceBranch, type GraphLayout, type GraphLine } from "./graph-layout.ts";

export const rowHeight = 34;
const margin = 18;

/** Many lanes stand closer together, so the subjects keep their room. */
function measure(lanes: number) {
  const step = Math.max(11, Math.min(19, 133 / Math.max(1, lanes - 1)));
  return { x: (lane: number) => margin + lane * step, width: 2 * margin + Math.max(0, lanes - 1) * step };
}
const y = (row: number) => (row + 0.5) * rowHeight;

/** Of a commit while a branch is highlighted: on the branch itself, merged into it, or neither. */
type Part = "traced" | "merged" | "muted";
type Trace = { color: string; partOf: (hash: string) => Part };

/** The names of the branches, and what they do. */
interface Names {
  /** The highlighted branch. */
  traced: CommitBranch | undefined;
  onTrace: (ref: string | null) => void;
  /** What the arrows of a branch open. */
  describeUpstream: (branch: CommitBranch) => ReactNode;
  showsRemotes: boolean;
}

interface Props {
  commits: Commit[];
  /** Below the commits, the one that they started from. It cannot be selected. */
  start?: { commit: Commit; label: string };
  /** Those that the lanes and colors are for. */
  branches: CommitBranch[];
  /** The branch that the list is restricted to. */
  center: string | undefined;
  now: number;
  selected: string | undefined;
  onSelect: (hash: string) => void;
  /** Without them, no commit has a name. */
  names?: Names;
}

export function CommitGraph({ commits: listed, start, branches, center, now, selected, onSelect, names }: Props) {
  const commits = useMemo(() => (start ? [...listed, start.commit] : listed), [listed, start]);
  const traced = names?.traced;
  const layout = useMemo(() => layoutGraph(commits, branches, center), [commits, branches, center]);
  const tip = traced?.tip;
  const trace = useMemo<Trace | undefined>(() => {
    const color = tip && layout.nodes.get(tip)?.color;
    if (!color) return undefined;
    const { direct, reached } = traceBranch(commits, tip);
    return { color, partOf: (hash) => (direct.has(hash) ? "traced" : reached.has(hash) ? "merged" : "muted") };
  }, [commits, layout, tip]);
  // Without a highlight, work that the main branch has already is a little dimmer than open work.
  const home = (branches.find(({ ref }) => ref === center) ?? branches.find(({ isDefault }) => isDefault))?.tip;
  const settled = useMemo(() => {
    if (trace || !home) return none;
    const { direct, reached } = traceBranch(commits, home);
    return new Set([...reached].filter((hash) => !direct.has(hash)));
  }, [commits, home, trace]);
  const hasNames = names !== undefined;
  const labels = useMemo(() => Map.groupBy(hasNames ? branches : [], (branch) => branch.tip), [branches, hasNames]);
  const { width } = measure(layout.lanes);

  return (
    <div
      className="commit-graph"
      style={{ "--trace": trace?.color, "--gutter": `${width}px`, "--row-height": `${rowHeight}px` } as CSSProperties}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !traced || event.currentTarget.querySelector(":popover-open")) return;
        event.preventDefault();
        event.stopPropagation();
        names!.onTrace(null);
      }}
    >
      <Lines layout={layout} rows={commits.length} trace={trace} settled={settled} commits={commits} start={start?.commit.hash} />
      <ol aria-label="Commits">
        {listed.map((commit) => (
          <li
            key={commit.hash}
            className={`commit-row ${trace?.partOf(commit.hash) ?? (settled.has(commit.hash) ? "settled" : "")}`}
            data-selected={commit.hash === selected || undefined}
            style={{ "--c": layout.nodes.get(commit.hash)!.color } as CSSProperties}
          >
            {names && labels.has(commit.hash) && <Labels {...names} branches={labels.get(commit.hash)!} traced={traced?.ref} />}
            {names?.showsRemotes && commit.isRemoteOnly && labels.has(commit.hash) && <span className="state">Remote only</span>}
            <button type="button" className="subject" aria-pressed={commit.hash === selected} title={commit.subject} onClick={() => onSelect(commit.hash)}>{commit.subject || "No message"}</button>
            <Origin commit={commit} now={now} />
          </li>
        ))}
        {start && <li className="commit-row start"><span>{start.label}</span><Origin commit={start.commit} now={now} /></li>}
      </ol>
    </div>
  );
}

function Origin({ commit: { shortHash, at }, now }: { commit: Commit; now: number }) {
  return (
    <>
      <code>{shortHash}</code>
      <time dateTime={new Date(at).toISOString()} title={exactTime(at)}>{shortAge(at, now)}</time>
    </>
  );
}

/** More names than this at one commit wait behind a button. */
const maxLabels = 2;

type LabelProps = Omit<Names, "traced"> & { traced: string | undefined };

function Labels({ branches, traced, ...props }: LabelProps & { branches: CommitBranch[] }) {
  const id = useId();
  // The highlighted one never hides, because its name also ends the highlight.
  const isHidden = branches.findIndex(({ ref }) => ref === traced) >= maxLabels;
  const shown = isHidden ? branches.toSorted((one, other) => Number(other.ref === traced) - Number(one.ref === traced)) : branches;
  const rest = shown.slice(maxLabels);
  return (
    <span className="labels">
      {shown.slice(0, maxLabels).map((branch) => <Label key={branch.ref} branch={branch} traced={traced} {...props} />)}
      {rest.length > 0 && (
        <>
          <button type="button" className="tag" aria-label={`${rest.length} more branches`} popoverTarget={id}>+{rest.length}</button>
          <Popover id={id} className="popover more-labels" aria-label="More branches">
            {rest.map((branch) => <Label key={branch.ref} branch={branch} traced={traced} {...props} />)}
          </Popover>
        </>
      )}
    </span>
  );
}

function Label({ branch, traced, showsRemotes, onTrace, describeUpstream }: LabelProps & { branch: CommitBranch }) {
  const id = useId();
  const { ref, name, isRemote, upstream } = branch;
  const isTraced = ref === traced;
  const comparison = showsRemotes && upstream ? `${upstream.ahead} ahead, ${upstream.behind} behind` : undefined;
  return (
    <span className="label">
      <button type="button" className={isRemote ? "tag remote" : "tag"} aria-label={`Branch ${name}`} aria-pressed={isTraced} title={isTraced ? `Clear highlight of ${name}` : `Highlight ${name} history`} onClick={() => onTrace(isTraced ? null : ref)}>{name}</button>
      {comparison && (
        <>
          <button type="button" className="tag arrows" aria-label={`${name} compared with ${upstream!.name}, ${comparison}`} title={`${comparison} of ${upstream!.name}`} popoverTarget={id}>
            ↑{upstream!.ahead} ↓{upstream!.behind}
          </button>
          <Popover id={id} className="popover upstream" aria-label="Remote comparison">{describeUpstream(branch)}</Popover>
        </>
      )}
    </span>
  );
}

const order: Record<Part, number> = { muted: 0, merged: 1, traced: 2 };
const soft = (color: string) => `color-mix(in srgb, ${color} 54%, white)`;
const settledColor = (color: string) => `color-mix(in srgb, ${color} 70%, white)`;
const mutedLine = "#e7e8ef";
const startColor = "#a6a9bd";
const none: ReadonlySet<string> = new Set();

const Lines = memo(function Lines({ layout, rows, trace, settled, commits, start }: { layout: GraphLayout; rows: number; trace: Trace | undefined; settled: ReadonlySet<string>; commits: Commit[]; start: string | undefined }) {
  const id = useId();
  const { x, width } = measure(layout.lanes);
  // A line into the highlighted branch is part of what was merged.
  const partOf = ({ child, isFirstParent }: GraphLine): Part | undefined => {
    const part = trace?.partOf(child);
    return part === "traced" && !isFirstParent ? "merged" : part;
  };
  // With the line from its merge, and the one back to where it began.
  const isSettled = ({ child, parent, isFirstParent }: GraphLine) => settled.has(isFirstParent ? child : parent);
  const lines = layout.lines.map((line) => ({ line, part: partOf(line) }));
  // What stands out most is on top.
  if (trace) lines.sort((one, other) => order[one.part!] - order[other.part!]);

  return (
    <svg className="graph-lines" width={width} height={rows * rowHeight} aria-hidden>
      {lines.map(({ line, part }) => {
        const key = `${line.child}-${line.parent}`;
        const blends = part === "merged" && trace!.partOf(line.child) === "traced";
        const color = part === "traced" ? trace!.color : part === "merged" ? soft(line.color) : part === "muted" ? mutedLine : isSettled(line) ? settledColor(line.color) : line.color;
        const gradient = `${id}-${key}`;
        return (
          <g key={key}>
            {blends && (
              <linearGradient id={gradient} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={y(line.from)} y2={y(line.from + 1)}>
                <stop offset="12%" stopColor={trace!.color} />
                <stop offset="92%" stopColor={color} />
              </linearGradient>
            )}
            <path data-line={key} data-part={part} fill="none" stroke={blends ? `url(#${gradient})` : color} strokeWidth={part === "traced" ? 3.5 : part === "merged" ? 2.4 : 2} d={draw(line, x, rows)} />
          </g>
        );
      })}
      {commits.map(({ hash }, row) => {
        const { lane, color } = layout.nodes.get(hash)!;
        const part = trace?.partOf(hash);
        return <circle key={hash} cx={x(lane)} cy={y(row)} r={part === "traced" ? 6 : 5} fill={hash === start ? startColor : part === "traced" ? trace!.color : part === "merged" ? soft(color) : part === "muted" ? "#dcdfea" : settled.has(hash) ? settledColor(color) : color} stroke="white" strokeWidth="2" />;
      })}
    </svg>
  );
});

/** Straight in its lane, with a bend in the first and the last gap where the lanes differ. */
function draw({ from, to, fromLane, lane, toLane }: GraphLine, x: (lane: number) => number, rows: number) {
  const bend = (row: number, start: number, end: number) => (start === end ? "" : ` V${y(row) + 6} C${x(start)} ${y(row) + 19} ${x(end)} ${y(row) + 21} ${x(end)} ${y(row + 1)}`);
  // Without a parent in the list, the line runs out of it.
  const bottom = to < rows ? y(to) : rows * rowHeight;
  const first = bend(from, fromLane, lane);
  const last = to < rows ? bend(to - 1, lane, toLane) : "";
  return `M${x(fromLane)} ${y(from)}${first}${last}${last ? "" : ` V${bottom}`}`;
}
