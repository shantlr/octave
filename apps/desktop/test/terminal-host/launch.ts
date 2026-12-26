import type { ImplementationKey } from "../../../../packages/core/src/worktrees/index.ts";

export const hostVariable = "OCTAVE_TERMINAL_HOST";

export interface HostLaunch {
  /** Everything that the host writes is below it. */
  profile: string;
  /** Data root of the worktrees. */
  root: string;
  discussions: { id: string; title: string; key?: ImplementationKey }[];
  hidden: boolean;
  /** Apps to offer without a real one. Launches are only written down. */
  fakeApps: boolean;
  shell?: { file: string; args: string[] };
}
