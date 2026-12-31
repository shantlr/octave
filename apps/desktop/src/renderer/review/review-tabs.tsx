import type { KeyboardEvent } from "react";
import type { ReviewTab } from "../panes.ts";

const names: Record<ReviewTab, string> = { changes: "Changes", commits: "Commits" };
const tabs = Object.keys(names) as ReviewTab[];

/** The IDs join each tab and its panel for screen readers. */
export const tabIds = (base: string, tab: ReviewTab) => ({ tab: `${base}-${tab}-tab`, panel: `${base}-${tab}` });

/** Without a `count`, nobody knows how many commits there are. */
export function ReviewTabs({ id, shown, count, onShow }: { id: string; shown: ReviewTab; count: number | undefined; onShow: (tab: ReviewTab) => void }) {
  // With two of them, each arrow key leads to the other one.
  const move = (event: KeyboardEvent<HTMLElement>) => {
    if ((event.key !== "ArrowLeft" && event.key !== "ArrowRight") || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    const next = tabs.find((tab) => tab !== shown)!;
    onShow(next);
    event.currentTarget.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
  };
  return (
    <div className="views review-tabs" role="tablist" aria-label="Review" onKeyDown={move}>
      {tabs.map((tab) => (
        <button key={tab} type="button" role="tab" data-tab={tab} id={tabIds(id, tab).tab} aria-controls={tabIds(id, tab).panel} aria-selected={tab === shown} tabIndex={tab === shown ? 0 : -1} onClick={() => onShow(tab)}>
          {names[tab]}{tab === "commits" && count !== undefined && <span className="count">{count}</span>}
        </button>
      ))}
    </div>
  );
}
