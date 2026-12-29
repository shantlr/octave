import type { DesignRevision } from "@octave/contracts";
import { useEffect, useRef } from "react";
import { Icon } from "../controls.tsx";
import { AsideGroup } from "./aside-group.tsx";
import { withAsideRuns } from "./aside-runs.ts";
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

/** Every revision of every direction. Several in a row that are set aside share one place. A single design has nothing to switch to. Beside them is what concerns all tweaks at once. */
export function VersionTabs({ designs, revision, control }: Pick<ScreenProps, "designs" | "control"> & { revision: DesignRevision }) {
  const row = useRef<HTMLElement>(null);
  const versions = designs.directions.flatMap(({ revisions }) => revisions);
  const count = versions.length;
  const places = withAsideRuns(versions, revision.id);
  useEffect(() => {
    if (!row.current) return;
    // It also reports once at the start, and again when the pane gets another width.
    const observer = new ResizeObserver(([entry]) => showActive(entry!.target as HTMLElement));
    observer.observe(row.current);
    return () => observer.disconnect();
  }, [revision.id, places.length]);

  /** The group with the chosen version changes or goes away, so the focus moves on to its tab. */
  const wantsFocus = useRef(false);
  useEffect(() => {
    if (!wantsFocus.current) return;
    wantsFocus.current = false;
    row.current?.querySelector<HTMLElement>('[aria-current="true"]')?.focus({ preventScroll: true });
  }, [revision.id]);

  const { tweaks } = control;
  const parts = revision.studio ? tweaks.views(revision) : [];
  if (count < 2 && parts.length === 0) return null;
  const isOriginal = tweaks.isOriginal(revision);
  const isShown = !tweaks.isHidden && !isOriginal;
  const settled = parts.filter(({ isCommitted }) => isCommitted).length;
  const tab = (version: DesignRevision, open: () => void) => {
    const label = designs.label(version);
    const isApproved = designs.approvedIds.has(version.id);
    const state = isApproved ? ", approved" : version.isSetAside ? ", set aside" : "";
    return (
      <button key={version.id} type="button" aria-label={state ? label + state : undefined} title={version.title + state} data-aside={version.isSetAside} aria-current={version.id === revision.id} onClick={open}>
        {isApproved && <Icon name="check" />}
        {label}
      </button>
    );
  };
  return (
    <footer className="versions" data-tweaks={parts.length > 0 || undefined}>
      {parts.length > 0 && <span className="tweak-summary">{isOriginal ? "Viewing original" : <>{settled} of {parts.length} <span>{parts.length === 1 ? "part " : "parts "}</span>committed</>}</span>}
      {count > 1 && <nav ref={row} className="viewports" aria-label="Design versions">
        {places.map((place) => Array.isArray(place)
          ? (
            <AsideGroup key={`from ${place[0]!.id}`} versions={place} label={designs.label} onOpen={(version) => { wantsFocus.current = true; control.open(version); }}>
              {tab}
            </AsideGroup>
          )
          : tab(place, () => control.open(place)))}
      </nav>}
      {parts.length > 0 && (
        <div className="tweak-actions">
          <button
            ref={tweaks.launcher}
            type="button"
            className="outline tweaks-show"
            aria-expanded={isShown}
            onClick={() => {
              tweaks.setHidden(isShown);
              if (!isShown) {
                tweaks.showOriginal(revision, false);
                tweaks.setCollapsed(false);
              }
            }}
          >
            <svg aria-hidden="true" viewBox="0 0 16 16" stroke="currentColor" fill="white" strokeWidth="1.5">
              <path d="M1 5H15M1 11H15" />
              <circle cx="5" cy="5" r="2" />
              <circle cx="11" cy="11" r="2" />
            </svg>
            Tweak design
          </button>
          <button type="button" className="outline" aria-pressed={isOriginal} onClick={() => tweaks.showOriginal(revision, !isOriginal)}>
            {isOriginal ? "Back to edits" : "Show original"}
          </button>
          <button type="button" className="outline" title="Parts that are committed stay as they are" onClick={() => tweaks.reset(revision)}>
            Reset drafts
          </button>
        </div>
      )}
    </footer>
  );
}
