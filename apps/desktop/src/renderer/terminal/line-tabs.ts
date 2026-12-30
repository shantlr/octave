import type { TerminalTab } from "@octave/contracts/terminal";

/** What the line shows. A closed tab stays in its place as it was, until its gap has folded shut. */
export interface LineTab {
  tab: TerminalTab;
  isShown: boolean;
  isLeaving: boolean;
}

/** The next line. What is not open any more leaves from behind the tab that it stood behind. */
export function nextLine(line: readonly LineTab[], tabs: readonly TerminalTab[], shownId: string | undefined): LineTab[] {
  const next: LineTab[] = tabs.map((tab) => ({ tab, isShown: tab.id === shownId, isLeaving: false }));
  const placeOf = (id: string | undefined) => next.findIndex(({ tab }) => tab.id === id);
  line.forEach((entry, index) => {
    if (placeOf(entry.tab.id) === -1) next.splice(placeOf(line[index - 1]?.tab.id) + 1, 0, { ...entry, isLeaving: true });
  });
  return next;
}
