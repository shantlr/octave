import type { DesignRevision } from "@octave/contracts";

/** The versions in their order. Set-aside ones that follow each other are one run, which ends at the version on screen. */
export function withAsideRuns(versions: readonly DesignRevision[], selectedId: string): (DesignRevision | DesignRevision[])[] {
  const runs: DesignRevision[][] = [];
  let last: DesignRevision | undefined;
  for (const version of versions) {
    const isCollapsible = (it: DesignRevision) => it.isSetAside === true && it.id !== selectedId;
    if (last && isCollapsible(last) && isCollapsible(version)) runs.at(-1)!.push(version);
    else runs.push([version]);
    last = version;
  }
  return runs.map((run) => (run.length === 1 ? run[0]! : run));
}
