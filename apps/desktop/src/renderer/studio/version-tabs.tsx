import type { DesignRevision } from "@octave/contracts";
import { useEffect, useRef } from "react";
import { Icon } from "../controls.tsx";
import type { ScreenProps } from "./studio-parts.tsx";

/** Enough of the next tab stays in sight to show that there is one. */
const besideActive = 40;

/** Scrolls only the row itself. `scrollIntoView` could also move the panes around it. */
function showActive(row: HTMLElement) {
  const tab = row.querySelector('[aria-current="true"]');
  if (!tab) return;
  const [seen, own] = [row.getBoundingClientRect(), tab.getBoundingClientRect()];
  if (own.left - besideActive < seen.left) row.scrollLeft += own.left - besideActive - seen.left;
  else if (own.right + besideActive > seen.right) row.scrollLeft += own.right + besideActive - seen.right;
}

/** Every revision of every direction, one click away. A single design has nothing to switch to. */
export function VersionTabs({ designs, revision, control }: Pick<ScreenProps, "designs" | "control"> & { revision: DesignRevision }) {
  const row = useRef<HTMLElement>(null);
  const versions = designs.directions.flatMap(({ revisions }) => revisions);
  const count = versions.length;
  useEffect(() => {
    if (!row.current) return;
    // It also reports once at the start, and again when the pane gets another width.
    const observer = new ResizeObserver(([entry]) => showActive(entry!.target as HTMLElement));
    observer.observe(row.current);
    return () => observer.disconnect();
  }, [revision.id, count]);

  if (count < 2) return null;
  return (
    <footer className="versions">
      <nav ref={row} className="viewports" aria-label="Design versions">
        {versions.map((version) => {
          const label = designs.label(version);
          const isApproved = designs.approvedIds.has(version.id);
          return (
            <button key={version.id} type="button" aria-label={isApproved ? `${label}, approved` : undefined} title={`${version.title}${isApproved ? ", approved" : ""}`} aria-current={version.id === revision.id} onClick={() => control.open(version)}>
              {isApproved && <Icon name="check" />}
              {label}
            </button>
          );
        })}
      </nav>
    </footer>
  );
}
