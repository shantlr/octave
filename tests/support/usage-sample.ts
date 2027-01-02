import type { Discussion, Implementation, Project, UsagePoint } from "@octave/contracts";

const types = ["brainstorming", "experiment", "implementation"] as const;
/** In millions of tokens, for each project and the seven days of a week. */
const week = [[94, 440, 92, 265, 90, 210, 56], [52, 142.7, 140, 270, 205, 170, 54], [30, 70, 65, 58, 102, 90, 30], [14, 30, 28, 37, 33, 45, 10]];
const titles = [
  ["Usage dashboard", "Compare chart layouts", "Usage reporting"],
  ["Offline notes", "Try sync strategies", "Sync queue"],
  ["Map controls", "Test map rendering", "Tile loading"],
  ["Navigation", "Try page transitions", "Publish pages"],
];
const project = (index: number) => index === 0 ? "project-octave" : `sample-project-${index}`;
const session = (index: number, type: number) => `sample-${index}-${types[type]}`;

/** Made-up usage of four projects with three kinds of sessions, the same as in the mockup of the dashboard. It goes back 75 days. */
export function sampleUsage(today = new Date(2027, 0, 2)) {
  const points: UsagePoint[] = [];
  for (let back = 0; back < 75; back++) {
    const weekday = ((6 - back) % 7 + 7) % 7;
    for (const [index, values] of week.entries()) {
      const first = weekday === 1 && index === 0 ? 0.1 : 0.16 + 0.08 * (weekday % 3);
      const second = weekday === 1 && index === 0 ? 0.65 : 0.12 + 0.09 * index;
      const factor = back < 7 ? 1 : 0.14 + 0.7 * (1 + Math.sin(back * 2.7 + index)) / 2;
      for (const [type, share] of [first, second, 1 - first - second].entries()) {
        const totalTokens = Math.round(values[weekday]! * share * factor * 1e6);
        const isClaude = (index + type + weekday) % 2 === 1;
        const usd = totalTokens / 1e6 * (isClaude ? 3.1 : 1.8);
        points.push({
          discussionId: session(index, type), backendId: isClaude ? "claude-code" : "codex",
          startedMs: new Date(today.getFullYear(), today.getMonth(), today.getDate() - back, 9).getTime(), report: "complete", totalTokens,
          input: totalTokens, cacheRead: 0, cacheWrite: 0, output: 0, apiEquivalent: { status: "complete", price: { lowUsd: usd * 0.9, highUsd: usd * 1.1 } },
        });
      }
    }
  }
  const projects: Project[] = ["Field Notes", "Atlas", "Website"].map((name, index) => ({ id: project(index + 1), name, color: "#6d5bd0", agentOverride: null }));
  const discussions: Discussion[] = titles.flatMap((list, index) => list.map((title, type) =>
    ({ id: session(index, type), title, homeProjectId: project(index), isTitleProvisional: false, linkedProjectIds: [], closedAt: "2027-01-01T10:00:00Z", agent: null })));
  const implementations: Implementation[] = titles.flatMap((list, index) => [1, 2].map((type) => ({
    id: `work-${index}-${type}`, discussionId: session(index, type), planningDiscussionId: session(index, 0), repositoryId: "sample", repositoryName: "sample",
    scope: { type: "goal", title: list[type]!, markdown: "", ...(type === 1 && { experiment: { question: "Which one reads better?", revision: 1, requirements: "", started: false, shares: [] } }) },
    baseRef: "refs/heads/main", base: "abc", targetRef: "refs/heads/main", branch: null, agent: { backendId: "codex", modelId: null, thinkingId: null },
    setupCommand: null, setup: { state: "none", exitCode: null, output: "" }, status: "started", issue: null, isDropped: false, completion: null,
  })));
  return { points, projects, discussions, implementations };
}
