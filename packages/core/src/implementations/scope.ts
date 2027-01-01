import { branchNameOf, titleSource, type ImplementationScope } from "@octave/contracts";
import { mockupPath, pagePath } from "./mockup.ts";
import type { StoredImplementation } from "./store.ts";

const words = (text: string) => text.trim().split("\n")[0]!.replace(/\s+/g, " ").trim();

/** The first line of a goal, cut between words. */
export function titleOf(goal: string) {
  const line = words(titleSource(goal));
  if (line.length <= 60) return line;
  const cut = line.slice(0, 60);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 30 ? cut.lastIndexOf(" ") : 60).trimEnd()}…`;
}

/** The first message of the discussion. The scope itself stands in front of it, as in front of the first message to every later session. */
export function firstMessage(scope: ImplementationScope) {
  if (scope.type === "brief" && scope.experiment) return `Run only the experiment “${scope.title}” (Ready ${scope.number}). Report findings. Do not start delivery.`;
  return scope.type === "brief" ? `Implement the approved brief “${scope.title}” (Ready ${scope.number}).` : scope.markdown;
}

/** The title in the first message of an approved brief. Undefined for any other message. */
export const titleOfLaunch = (text: string) => /^Implement the approved brief “(.+)” \(Ready \d+\)\.$/.exec(text.trim())?.[1];

/**
 * What every new session gets first. A session that joins later only gets the latest messages, so the scope would otherwise be
 * lost after a change of the agent. Rules of the repository are named, because agents start without the settings of the person.
 */
export function introduce({ scope, branch, baseRef, base, mockupExported }: StoredImplementation, labels: string[] = []) {
  const about = scope.type === "brief" && !scope.experiment ? "The person approved this brief. It is the scope of the work, and it does not change." : scope.experiment ? scope.experiment.started ? "The person approved delivery in the existing experiment checkout." : "Experiment only. Compare promising approaches in running code against the criteria. Preserve runnable examples. Lead each report with a short conclusion, then compare alternatives in separate paragraphs including rejected options, example paths and unresolved questions. Do not start delivery until explicitly authorized through Handoff." : "The person wants this small fix. It is the whole scope of the work.";
  return `You are implementing something in a Git repository.

- Your working folder is a checkout that was made for this work alone. It is on the branch ${branch}, which started from ${branchNameOf(baseRef)} at ${base.slice(0, 10)}. Work only in this folder.
- Before you change something, read the instructions of the repository, such as AGENTS.md or CLAUDE.md, where they exist.
- You can commit on this branch. Do not push, merge, switch branches or remove the checkout. The person looks at the result and decides what comes next.
- Files can have changed since your last look, also because the person edits them. Keep those changes.

${about}

<scope>
${scope.markdown.trim()}
</scope>${mockupInstructions(mockupExported, labels)}`;
}

function mockupInstructions(exported: number | null, labels: string[]) {
  if (exported === null) return "";
  if (labels.length > 1) {
    const list = labels.map((label, index) => `${label} · ${pagePath(index)}`).join("\n");
    return "\n\n" + (exported ? "Inspect every approved mockup as a design reference and verify the finished UI against each at matching sizes and states. Report any gaps." : "Mockup export failed. Do not rely on these paths. Report what remains unverified.") + "\n" + list;
  }
  if (!exported) return `

Octave could not export the approved mockup to ${mockupPath}. Explicitly report the inaccessible mockup by label and revision and what remains unverified. Do not rely on any file at that path.`;
  return `

The approved mockup is at ${mockupPath}. Inspect it before implementing. Treat it as design reference only. Compare the finished UI side by side with it at the same size and in matching states. Check layout, spacing, typography, colors and interactions, fix discrepancies within scope and verify again. Explicitly report any mockup you cannot access by label and path, and any visual checks you could not complete.`;
}
