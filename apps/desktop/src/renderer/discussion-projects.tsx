import { useLayoutEffect, useRef, useState } from "react";
import type { Project } from "@octave/contracts";
import { Tile } from "./controls.tsx";
import { isMac } from "./shortcuts.ts";

export const modifier = isMac ? "⌘" : "Ctrl+";
const initial = 176;
const min = 156;
const max = 280;

export function DiscussionProjects({ projects, selected, onPick }: {
  projects: Project[];
  selected: string;
  onPick: (id: string) => void;
}) {
  const [width, setWidth] = useState(initial);
  const drag = useRef<{ id: number; offset: number } | null>(null);
  const active = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { active.current?.scrollIntoView({ block: "nearest" }); }, [selected]);
  const resize = (next: number) => setWidth(Math.min(max, Math.max(min, Math.round(next))));
  return (
    <>
      <nav id="discussion-projects" aria-label="Project" style={{ width }}>
        <div>Projects <kbd title="Previous or next project">{modifier} ↑ ↓</kbd></div>
        {projects.map((project, index) => (
          <button key={project.id} ref={project.id === selected ? active : null} type="button" aria-pressed={project.id === selected}
            title={project.name} onClick={() => onPick(project.id)}>
            <Tile {...project} /><span>{project.name}</span>
            {index < 9 && <kbd aria-hidden>{modifier}{index + 1}</kbd>}
          </button>
        ))}
      </nav>
      <div role="separator" aria-label="Project sidebar width" aria-controls="discussion-projects" aria-orientation="vertical"
        tabIndex={0} aria-valuemin={min} aria-valuemax={max} aria-valuenow={width} aria-valuetext={width + " pixels"}
        title="Drag or use ← → to resize · Double-click to reset"
        onPointerDown={(event) => {
          if (event.button !== 0 || drag.current) return;
          event.preventDefault();
          drag.current = { id: event.pointerId, offset: width - event.clientX };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (drag.current?.id === event.pointerId) resize(event.clientX + drag.current.offset);
        }}
        onLostPointerCapture={() => { drag.current = null; }}
        onDoubleClick={() => resize(initial)}
        onKeyDown={(event) => {
          if (event.metaKey || event.ctrlKey || event.altKey) return;
          const steps: Record<string, number> = { ArrowLeft: width - 8, ArrowRight: width + 8, Home: min, End: max, Enter: initial };
          const next = steps[event.key];
          if (next === undefined) return;
          event.preventDefault();
          resize(next);
        }}
      />
    </>
  );
}
