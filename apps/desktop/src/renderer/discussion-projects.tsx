import { useLayoutEffect, useRef } from "react";
import type { Project } from "@octave/contracts";
import { Tile } from "./controls.tsx";
import { ResizeHandle } from "./resize-handle.tsx";
import { isMac } from "./shortcuts.ts";

export const modifier = isMac ? "⌘" : "Ctrl+";
const widths = { min: 156, max: 280, initial: 176 };

export function DiscussionProjects({ projects, selected, onPick }: {
  projects: Project[];
  selected: string;
  onPick: (id: string) => void;
}) {
  const width = useRef<number>(widths.initial);
  const nav = useRef<HTMLElement>(null);
  const active = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { active.current?.scrollIntoView({ block: "nearest" }); }, [selected]);
  return (
    <>
      <nav ref={nav} id="discussion-projects" aria-label="Project" style={{ width: width.current }}>
        <div>Projects <kbd title="Previous or next project">{modifier} ↑ ↓</kbd></div>
        {projects.map((project, index) => (
          <button key={project.id} ref={project.id === selected ? active : null} type="button" aria-pressed={project.id === selected}
            title={project.name} onClick={() => onPick(project.id)}>
            <Tile {...project} /><span>{project.name}</span>
            {index < 9 && <kbd aria-hidden>{modifier}{index + 1}</kbd>}
          </button>
        ))}
      </nav>
      <ResizeHandle label="Project sidebar width" describe={(value) => `${value} pixels`} aria-controls="discussion-projects" title="Drag or use ← → to resize · Double-click to reset"
        width={width} pane={nav} limits={widths} side="left" step={8} reset={widths.initial} />
    </>
  );
}
