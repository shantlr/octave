import type { Commit } from "@octave/contracts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

const none: Commit[] = [];

/** Which commit has its details open. `list` is what scrolls. */
export function useCommitSelection(commits: Commit[] = none) {
  const [selected, select] = useState<string>();
  const list = useRef<HTMLDivElement>(null);
  // The details stay open until they are closed. When their commit leaves the list, they show the first one.
  const commit = selected === undefined ? undefined : commits.find(({ hash }) => hash === selected) ?? commits[0];
  useEffect(() => {
    if (commit && commit.hash !== selected) select(commit.hash);
  }, [commit, selected]);
  const isOpen = commit !== undefined;
  // Below the list, the details can cover the row that opened them.
  useLayoutEffect(() => {
    if (isOpen) list.current?.querySelector("[data-selected]")?.scrollIntoView({ block: "nearest" });
  }, [isOpen]);
  const close = () => {
    const row = list.current?.querySelector<HTMLElement>("[data-selected] .subject");
    select(undefined);
    row?.focus({ preventScroll: true });
  };
  return { list, commit, select, close };
}
