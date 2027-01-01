import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AgentSelection, ModelUsage, RunUsage, UsageSource } from "@octave/contracts";
import { Core, type AgentConnector, type AgentMessage } from "@octave/core";
import { runIdFor } from "@octave/core/ids";
import { fixtureIds, scenarios } from "@octave/core/scenarios";
import { prepareProfile } from "../../apps/desktop/src/main/profile.ts";
import type { Launch } from "../../apps/desktop/src/main/launch.ts";
import { bundledRates } from "../../packages/core/src/pricing/litellm.ts";
import { Store } from "../../packages/core/src/store.ts";

const model = (modelId: string | null, inputTokens: number | null, cachedTokens: number | null, cacheWriteTokens: number | null, outputTokens: number | null, change: Partial<ModelUsage> = {}): ModelUsage => ({
  modelId,
  inputTokens,
  cachedTokens,
  cacheWriteTokens,
  outputTokens,
  reasoningTokens: null,
  totalTokens: (inputTokens ?? 0) + (cachedTokens ?? 0) + (cacheWriteTokens ?? 0) + (outputTokens ?? 0),
  ...change,
});
const report = (models: ModelUsage[], costUsd: number | null = null): RunUsage => {
  const sum = (name: "inputTokens" | "cachedTokens" | "outputTokens" | "totalTokens") => models.reduce((total, one) => total + (one[name] ?? 0), 0);
  return { inputTokens: sum("inputTokens"), cachedTokens: sum("cachedTokens"), outputTokens: sum("outputTokens"), totalTokens: sum("totalTokens"), costUsd, models, leftOut: null };
};

/** A model that gets its first public price only after its reply. */
export const laterModel = "claude-made-up-6";

/** As long as an adapter lets a name be, and without a place to break. */
export const longModel = `claude-${"longname".repeat(24)}`;

interface Reply {
  question: string;
  answer: string;
  backendId?: "claude-code" | "codex";
  source?: UsageSource;
  usage: RunUsage | null;
}

const paragraph = "A booking without a passenger type counts as an adult, so every saved booking keeps its price. ";

/** Made-up replies, one for each way that a report can look. The keys are submission IDs. */
export const usageReplies = {
  complete: { question: "What happens to old bookings?", answer: `Old bookings stay valid.\n\n${paragraph}`, usage: report([model("claude-opus-5-5", 1240, 184_300, 0, 3120), model("claude-haiku-5-5", 5210, 0, 0, 640)], 0.1893) },
  continued: { question: "And groups?", answer: `Groups need one type each.\n\n${paragraph.repeat(3)}`, usage: report([model("claude-opus-5-5", 860, 121_400, 18_900, 2050)], 0.4127) },
  codex: { question: "Can you check that, Codex?", answer: `It holds.\n\n${paragraph.repeat(2)}`, backendId: "codex", usage: report([model("gpt-6-luna", 9_400, 41_200, 0, 1_830, { reasoningTokens: 960 })]) },
  retrospective: { question: "Try the newest model.", answer: `Same answer.\n\n${paragraph}`, usage: report([model(laterModel, 2000, 0, 0, 500)], 0.02) },
  gaps: { question: "Now with a helper.", answer: `The helper agrees.\n\n${paragraph}`, usage: report([model("claude-haiku-5-5", 400, 11_739, null, 132, { totalTokens: 15_459 }), model("claude-unlisted-preview", 3000, 0, 0, 200)], 0.031) },
  silent: { question: "One more time.", answer: `Nothing changed.\n\n${paragraph}`, backendId: "codex", usage: null },
  replayed: { question: "Play it again.", answer: `From a recording.\n\n${paragraph}`, source: "replay", usage: report([model(longModel, 1000, 0, 0, 200)], 0.5) },
  old: { question: "How was it before?", answer: `From an older Octave.\n\n${paragraph.repeat(4)}`, usage: { ...report([model("claude-haiku-5-5", 4, 11_739, 0, 132, { totalTokens: 15_459 })]), models: null } },
} satisfies Record<string, Reply>;

export const usageDiscussion = "discussion-usage";
export const usageRun = (name: keyof typeof usageReplies) => runIdFor(name);

/** Sessions that rank in the order of their index. Every third one is an implementation. */
const rankedSession = (index: number) => `discussion-ranked-${index}`;

/** Fills a new profile through the real core, so that prices and shares are stored the way a live run stores them. Contacts nobody. */
export function writeUsageProfile(profile: Launch["profile"], dashboard = false, extraSessions = 0) {
  const path = join(prepareProfile(profile).data, "octave.db");
  let send: (message: AgentMessage) => void = () => {};
  let source: UsageSource = "live";
  const backend = (id: string, name: string) => ({ id, name, kind: "live" as const, availability: { status: "available" as const }, models: [], thinkingLevels: [], defaults: { modelId: null, thinkingId: null } });
  const agent: AgentConnector = {
    catalog: { backends: [backend("claude-code", "Claude Code"), backend("codex", "Codex")] },
    onCatalogChange() {},
    restoreCatalog() {},
    refreshCatalog() {},
    connect: (_, onMessage) => ((send = onMessage), { source, answer() {}, cancel() {}, close() {} }),
  };
  const { submission: _, ...scenario } = scenarios["busy-workspace"];
  const core = Core.start({ databasePath: path, scenario, agent, record: () => {}, onEvent: () => {} });
  core.handle({ type: "discussion.create", discussionId: usageDiscussion, projectId: fixtureIds.octave });
  for (const [submissionId, reply] of Object.entries(usageReplies) as [string, Reply][]) {
    source = reply.source ?? "live";
    const selection: AgentSelection = { backendId: reply.backendId ?? "claude-code", modelId: null, thinkingId: null };
    const result = core.handle({ type: "message.submit", discussionId: usageDiscussion, submissionId, text: reply.question, selection });
    if (result.status !== "accepted") throw new Error(result.reason);
    send({ type: "session", sequence: 1, providerSessionId: `session-${selection.backendId}`, effective: null });
    send({ type: "text", sequence: 2, text: reply.answer });
    if (reply.usage) send({ type: "usage", sequence: 3, usage: reply.usage });
    send({ type: "completed", sequence: reply.usage ? 4 : 3 });
  }
  core.handle({ type: "discussion.rename", discussionId: usageDiscussion, title: "Reply details" });
  const dates = new Map<string, number>();
  if (dashboard) {
    source = "live";
    for (let day = 1; day <= 60; day++) {
      for (const [discussionId, backendId, modelId] of [[fixtureIds.checkout, "codex", "gpt-6-luna"], [fixtureIds.diagnostics, "claude-code", "claude-opus-5-5"]] as const) {
        const submissionId = backendId + "-history-" + day;
        const selection = { backendId, modelId: null, thinkingId: null };
        const result = core.handle({ type: "message.submit", discussionId, submissionId, text: "Check labels", selection });
        if (result.status !== "accepted") throw new Error(result.reason);
        send({ type: "usage", sequence: 1, usage: report([model(modelId, 1200, 1000 * (10 + (day * (backendId === "codex" ? 43 : 79)) % 130), 0, 320)]) });
        send({ type: "completed", sequence: 2 });
        const date = new Date();
        dates.set(runIdFor(submissionId), date.setDate(date.getDate() - day));
      }
    }
    for (let index = 1; index <= extraSessions; index++) {
      const discussionId = rankedSession(index);
      core.handle({ type: "discussion.create", discussionId, projectId: fixtureIds.octave });
      core.handle({ type: "discussion.rename", discussionId, title: `Sample session ${index}` });
      const backendId = index % 2 ? "codex" : "claude-code";
      // The second session also has a run without a report, and the last one has nothing else.
      const silent = index === extraSessions ? [true] : index === 2 ? [false, true] : [false];
      for (const [run, isSilent] of silent.entries()) {
        const submissionId = `${discussionId}-${run}`;
        const result = core.handle({ type: "message.submit", discussionId, submissionId, text: "Check labels", selection: { backendId, modelId: null, thinkingId: null } });
        if (result.status !== "accepted") throw new Error(result.reason);
        if (!isSilent) send({ type: "usage", sequence: 1, usage: report([model(index % 2 ? "gpt-6-luna" : "claude-opus-5-5", 1200, 10_000 * (extraSessions + 20 - index), 0, 320)]) });
        send({ type: "completed", sequence: isSilent ? 1 : 2 });
        const date = new Date();
        dates.set(runIdFor(submissionId), date.setDate(date.getDate() - index % 2));
      }
    }
  }
  core.close();

  // The next price file knows the new model. A day later than the bundled one, as a download would be.
  const store = new Store(path);
  const observedAt = new Date(Date.parse(bundledRates.observedAt) + 86_400_000).toISOString();
  store.saveRates({ ...bundledRates, observedAt, models: { ...bundledRates.models, [laterModel]: { provider: "anthropic", prices: { input_cost_per_token: 1e-6, output_cost_per_token: 5e-6 } } } });
  if (dashboard) {
    for (const [backendId, usedPercent, window, minutes] of [["codex", 36, "PT5H", 102], ["claude-code", 72, "P7D", 3120]] as const) {
      const meter = { meterId: window === "PT5H" ? "five_hour" : "seven_day", label: null, window, usedPercent, used: null, limit: null, remaining: null, unit: null, status: null, resetsAt: new Date(Date.now() + minutes * 60000).toISOString() };
      store.saveQuota({ backendId, failedAt: null, snapshot: { receivedAt: Date.now() - 120000, pools: [{ poolId: backendId === "codex" ? "codex" : "plan", label: "Plan usage", state: "available", meters: [meter] }] } });
    }
  }
  store.close();
  const database = new DatabaseSync(path);
  // Older versions did not store where a run came from.
  database.prepare("UPDATE runs SET source = NULL, rates = NULL WHERE id = ?").run(usageRun("old"));
  for (const [id, ms] of dates) database.prepare("UPDATE runs SET started_ms = ?, finished_ms = ? WHERE id = ?").run(ms, ms + 100, id);
  if (extraSessions) database.prepare("INSERT INTO project_repositories(id, project_id, path, position) VALUES ('sample', ?, 'sample', 1)").run(fixtureIds.octave);
  for (let index = 3; index <= extraSessions; index += 3) {
    database.prepare(`INSERT INTO implementations(id, launch_id, request, discussion_id, planning_discussion_id, repository_id, scope, base_ref, agent, created_at, base, status, setup_state)
      VALUES (?, ?, '{}', ?, ?, 'sample', ?, 'refs/heads/main', '{"backendId":"codex","modelId":null,"thinkingId":null}', '2026-01-20T10:00:00Z', 'abc', 'started', 'none')`)
      .run(`work-${index}`, `launch-${index}`, rankedSession(index), usageDiscussion, JSON.stringify({ type: "quick-fix", title: `Sample session ${index}`, markdown: "# Sample" }));
  }
  database.close();
}
