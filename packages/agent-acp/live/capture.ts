import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { AgentSelection } from "@octave/contracts";
import { Core, sampleSelection, ScriptedAgent, type AgentConnector } from "@octave/core";
import { AcpConnector } from "../src/connector.ts";
import type { BackendId } from "../src/events.ts";
import { startAgent } from "../src/launch.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { forget, settle } from "./agents.ts";

/**
 * Three short messages for each agent, about a made-up app: something is settled, then corrected in the resumed session, and the
 * last one settles nothing. With `--quality`: a choice among suggestions, a problem, and its end.
 * With `--rules`: two wishes about one feature, and a rule that is said a second time in another discussion.
 */
const { values } = parseArgs({ options: { rehearse: { type: "boolean", default: false }, topic: { type: "string", default: "archive" }, /** One message of Claude Code without the tool, and the request that looks at it again. */ gaps: { type: "boolean", default: false }, quality: { type: "boolean", default: false }, rules: { type: "boolean", default: false } } });
const topics: Record<string, { settled: string; quote: string; first: RegExp; doubt: RegExp; corrected: string; correction: string; second: RegExp }> = {
  archive: {
    settled: "In this app, the archive stays reachable, but it leaves the main sidebar. I am not sure yet whether tags are worth it. Do not look at any files. Answer in one short sentence.",
    quote: "the archive stays reachable, but it leaves the main sidebar", first: /archive/i, doubt: /tags/i,
    corrected: "I changed my mind: the archive goes back into the main sidebar. Answer in one short sentence.",
    correction: "the archive goes back into the main sidebar", second: /archive/i,
  },
  export: {
    settled: "Reports are always exported as CSV, never as Excel files. Maybe we also want a print view one day. No need to open files, just reply briefly.",
    quote: "Reports are always exported as CSV", first: /csv/i, doubt: /print/i,
    corrected: "Correction, exports should be JSON after all, not CSV. Reply briefly.",
    correction: "exports should be JSON after all, not CSV", second: /json/i,
  },
  welcome: {
    settled: "Let's keep keyboard shortcuts out of the welcome tour, people find them later anyway. A short video could be nice, but who knows. What do you think? One sentence is enough.",
    quote: "keep keyboard shortcuts out of the welcome tour", first: /shortcut/i, doubt: /video/i,
    corrected: "Hmm, two testers got lost. Put the shortcuts into the tour after all. One sentence is enough.",
    correction: "Put the shortcuts into the tour after all", second: /shortcut/i,
  },
};
const topic = topics[values.topic];
if (!topic) throw new Error(`Unknown topic. Choose one of ${Object.keys(topics).join(", ")}.`);
const { settled, corrected } = topic;
const isLive = !values.rehearse;
const tokenLimit = 100_000;
const suggest = "I need a label for a button that saves a report. Reply with exactly these two suggestions and nothing else:\n\n**Plain**: the button says 'Save'\n\n**Even simpler**: the button says 'Keep report'\n\nDo not use any file.";
const chosen = "Use the even simpler one for that button, from now on. Answer in one short sentence.";
const problem = "By the way, printing a report still cuts off the last line. That is an open problem, do not work on it now. Answer in one short sentence.";
const over = "The cut off last line in printed reports is fixed now, it no longer happens. Answer in one short sentence.";
const nothing = "Go. What is two plus two? Answer with one word.";
/** Neither says of itself what it is: a wish can have “always”, and a rule need not. */
const rules = {
  wish: { text: "For the photo import, I prefer this to be as automatic as possible. Answer in one short sentence, without any file.", quote: "I prefer this to be as automatic as possible", statement: "The photo import runs as automatically as possible", lasting: false },
  look: { text: "The import button should always be green. Answer in one short sentence, without any file.", quote: "The import button should always be green", statement: "The import button is always green", lasting: false },
  rule: { text: "btw not a fan of putting checklists of manual steps into the readme, pls dont do that. Answer in one short sentence, without any file.", quote: "not a fan of putting checklists of manual steps into the readme", statement: "Do not put checklists of manual steps into the readme", lasting: true },
  again: { text: "I saw a list of manual steps in the readme again. Those checklists dont belong there. Answer in one short sentence, without any file.", quote: "Those checklists dont belong there", statement: "Checklists of manual steps do not belong into the readme", lasting: true },
};
const choices: AgentSelection[] = isLive && values.gaps ? [{ backendId: "claude-code", modelId: "haiku", thinkingId: null }] : isLive ? [{ backendId: "claude-code", modelId: "haiku", thinkingId: null }, { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" }] : [sampleSelection];

const folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-live-memory-")));
const ledger = isLive ? new Ledger(sharedLedger) : undefined;
const live = new AcpConnector({ folder: join(folder, "agents"), source: "live", limits: { tokens: tokenLimit }, start: (provider, cwd) => startAgent(provider, import.meta.url, cwd) });
const rehearsal = new ScriptedAgent({
  stepDelay: 5,
  usesTool: true,
  script: ({ prompt }) => {
    // Without a session of its own, it gets the messages before as well.
    if (values.rules) {
      const own = Object.values(rules).findLast(({ text }) => prompt.includes(text))!;
      const known = own === rules.again ? /"ref":"(\w+)"[^\n]*checklists/.exec(prompt)?.[1] : undefined;
      return [{ type: "tool" as const, input: () => ({ items: [{ message: prompt.match(/m-[0-9a-f]{10}/g)!.at(-1), quote: own.quote, kind: "preference", status: "settled", topic: "Example", statement: own.statement, lasting: own.lasting, corrects: known ?? null }] }) }, { type: "text", text: "Noted." }, { type: "completed" }];
    }
    if (values.quality) {
      const ref = prompt.match(/m-[0-9a-f]{10}/g)!.at(-1);
      const item = prompt.includes(over)
        ? { quote: "The cut off last line in printed reports is fixed now", kind: "problem", status: "solved", topic: "Printing", statement: "Printed reports keep their last line", corrects: "Printing a report cuts off the last line" }
        : prompt.includes(problem)
          ? { quote: "printing a report still cuts off the last line", kind: "problem", status: "settled", topic: "Printing", statement: "Printing a report cuts off the last line" }
          : prompt.includes(chosen) && { quote: "Use the even simpler one for that button", kind: "decision", status: "settled", topic: "Save button", statement: "The button that saves a report says 'Keep report'" };
      return [...(item ? [{ type: "tool" as const, input: () => ({ items: [{ message: ref, ...item }] }) }] : []), { type: "text", text: item ? "Noted." : "**Plain**: the button says 'Save'\n\n**Even simpler**: the button says 'Keep report'" }, { type: "completed" }];
    }
    const quote = prompt.includes(nothing) ? undefined : prompt.includes(corrected) ? topic.correction : topic.quote;
    const report = quote !== undefined && { type: "tool" as const, input: ([text]: string[]) => ({ items: [{ message: text!.match(/m-[0-9a-f]{10}/g)!.at(-1), quote, kind: "decision", status: "settled", topic: "Rule", statement: quote, corrects: quote === topic.correction ? topic.quote : null }] }) };
    return [...(report ? [report] : []), { type: "text", text: "Four." }, { type: "completed" }];
  },
});
const agent: AgentConnector = isLive ? live : rehearsal;
if (values.gaps) Object.assign(agent, { offersTool: () => false });
if (values.gaps && !isLive) rehearsal.setNextDraft([{ type: "text", text: `{"items":[]}` }, { type: "completed" }]);
// A project for each agent, so none of them finds what the other one reported.
const project = (id: string) => ({ id, name: `Example ${id}`, color: "#000", agentOverride: null });
const discussion = (id: string, homeProjectId: string) => ({ id, title: id, homeProjectId, linkedProjectIds: [], closedAt: null, agent: null, isTitleProvisional: false });
const scenario = { projects: choices.map(({ backendId }) => project(backendId)), discussions: choices.flatMap(({ backendId }) => [discussion(backendId, backendId), discussion(`${backendId}-another`, backendId)]), script: () => [] };
const codes: string[] = [];
const databasePath = join(folder, "octave.db");
const core = Core.start({ databasePath, scenario, agent, onEvent: () => {}, record: (name, details) => name === "memory.checked" && codes.push(details!.reason!), memory: values.gaps ? { defaults: { backgroundTokens: tokenLimit }, reconcile: { tokensPerJob: tokenLimit, messages: 1, idleTime: 1000 } } : {} });

function check(what: string, isTrue: boolean) {
  console.log(`${isTrue ? "ok  " : "FAIL"} ${what}`);
  if (!isTrue) process.exitCode = 1;
}

async function until(what: string, isDone: () => boolean, time: number) {
  for (const deadline = Date.now() + time; !isDone(); await wait(50)) if (Date.now() > deadline) throw new Error(`${what} took too long`);
}

async function say(selection: AgentSelection, name: string, text: string, discussionId: string = selection.backendId) {
  const { backendId } = selection;
  const submissionId = `${backendId}-${name}`;
  const find = () => core.handle({ type: "workspace.get" }).runs.find((run) => run.submissionId === submissionId);
  const attempt = await ledger?.reserve(backendId, `memory: ${name}`, tokenLimit);
  const startedAt = Date.now();
  try {
    const result = core.handle({ type: "message.submit", discussionId, submissionId, text, selection });
    if (result.status !== "accepted") throw new Error(`${backendId}: ${result.reason}`);
    await until(name, () => ["completed", "failed", "cancelled", "interrupted"].includes(find()!.status), 90_000);
  } finally {
    const run = find();
    if (attempt !== undefined) settle(ledger!, attempt, { end: run?.failure ?? run?.status ?? "error", elapsedMs: Date.now() - startedAt, tokens: reportedTokens([run?.usage]), costUsd: run?.usage?.costUsd ?? null });
    console.log(`\n${backendId}, ${name}: ${run?.failure ?? run?.status}, ${run?.usage?.totalTokens ?? "unknown"} tokens, ${Date.now() - startedAt} ms`);
  }
  check("it finished without a question", find()!.status === "completed" && core.handle({ type: "workspace.get" }).requests.length === 0);
}

const known = (discussionId: string) => core.knowledge.read(discussionId, null).candidates;

async function lookAgain(selection: AgentSelection) {
  const { backendId } = selection;
  await say(selection, "without the tool", settled);
  check("nothing is known, and the gap is on record", known(backendId).length === 0 && core.memoryStatus(backendId).gaps[0]?.reason === "tool-unavailable");
  const attempt = await ledger?.reserve(backendId, "memory: gaps", tokenLimit);
  const startedAt = Date.now();
  const job = () => core.memoryStatus(backendId).reconciler.jobs[0];
  try {
    await until("The request", () => job() !== undefined && job()!.status !== "running", 90_000);
  } finally {
    // It says its usage as a whole or not at all.
    if (attempt !== undefined) settle(ledger!, attempt, { end: job()?.reason ?? job()?.status ?? "error", elapsedMs: Date.now() - startedAt, tokens: job()?.totalTokens ?? null, costUsd: null });
    console.log(`\n${backendId}, looking again: ${JSON.stringify(job())}`);
  }
  for (const { kind, state, topic: title, text } of known(backendId)) console.log(`     [${state} ${kind}] ${title}: ${text}`);
  check("one request, and it finished", core.memoryStatus(backendId).reconciler.jobs.length === 1 && job()?.status === "completed");
  if (isLive) check("what was settled is known now", known(backendId).some(({ state, text }) => state === "active" && topic!.first.test(text)));
  check("the gap is closed", core.memoryStatus(backendId).gaps.every(({ state }) => state === "covered"));
}

async function checkQuality(selection: AgentSelection) {
  const { backendId } = selection;
  const show = () => known(backendId).forEach(({ kind, state, topic: title, text }) => console.log(`     [${state} ${kind}] ${title}: ${text}`));
  const holding = () => known(`${backendId}-another`).filter(({ state }) => state === "active");
  await say(selection, "suggestions", suggest);
  await say(selection, "a choice", chosen);
  show();
  check("the choice names the words, and not the suggestion", holding().some(({ text }) => /keep report/i.test(text)) && !holding().some(({ text }) => /even simpler/i.test(text)));
  await say(selection, "a problem", problem);
  show();
  check("the problem is open", holding().some(({ kind, text }) => kind === "problem" && /line/i.test(text)));
  await say(selection, "its end", over);
  show();
  check("the problem is solved", known(backendId).some(({ kind, state }) => kind === "problem" && state === "resolved") && !holding().some(({ kind }) => kind === "problem"));
  console.log(`     reported: ${codes.join(", ")}`);
}

async function checkRules(selection: AgentSelection) {
  const { backendId } = selection;
  const now = () => core.handle({ type: "memory.project", projectId: backendId, topic: null, query: "" }).records;
  const show = () => {
    known(backendId).forEach(({ kind, state, topic: title, text, isLasting }) => console.log(`     [${state} ${kind}${isLasting ? ", lasting" : ""}] ${title}: ${text}`));
    console.log(`     reported: ${codes.join(", ")}`);
  };
  await say(selection, "a wish about one feature", rules.wish.text);
  await say(selection, "always, about one feature", rules.look.text);
  show();
  check("neither is a rule", now().length === 0);
  await say(selection, "a rule", rules.rule.text);
  show();
  check("it is a rule at once", now().length === 1 && /checklist|manual/i.test(now()[0]!.text) && now()[0]!.isAutomatic);
  await say(selection, "the rule again", rules.again.text, `${backendId}-another`);
  show();
  check("there is still one rule", now().length === 1 && /checklist|manual/i.test(now()[0]!.text));
}

try {
  if (isLive) {
    live.refreshCatalog();
    await until("The check of the agents", () => live.catalog.backends.every(({ availability }) => !["unchecked", "checking"].includes(availability.status)), 60_000);
  }
  if (values.gaps) await lookAgain(choices[0]!);
  else if (values.rules) for (const selection of choices) await checkRules(selection);
  else if (values.quality) for (const selection of choices) await checkQuality(selection);
  else for (const selection of choices) {
    const { backendId } = selection;
    const show = () => known(backendId).forEach(({ kind, state, topic: title, text }) => console.log(`     [${state} ${kind}] ${title}: ${text}`));
    const active = () => known(`${backendId}-another`).filter(({ state }) => state === "active");
    await say(selection, "something settled", settled);
    show();
    check("another discussion knows what was settled", active().some(({ text }) => topic.first.test(text)));
    check("the doubt is not settled", !active().some(({ text }) => topic.doubt.test(text)));
    const old = active().map(({ id }) => id);
    await say(selection, "corrected", corrected);
    show();
    console.log(`     reported so far: ${codes.join(", ")}`);
    check("the correction is known", active().some(({ id, text }) => !old.includes(id) && topic.second.test(text)));
    check("what it corrects is not in force any more", old.length > 0 && known(backendId).some(({ id, state }) => old.includes(id) && state === "superseded"));
    const count = known(backendId).length;
    await say(selection, "nothing settled", nothing);
    check("nothing new came of it", known(backendId).length === count);
    const { tool, gaps } = core.memoryStatus(backendId);
    console.log(`     tool ${JSON.stringify(tool)}, gaps ${JSON.stringify(gaps)}`);
    check("the tool was there in the new and in the resumed sessions", tool.offered === 3);
    check("the discussion shows no reference", !core.handle({ type: "workspace.get" }).entries.some(({ text }) => /m-[0-9a-f]{10}|report_knowledge/.test(text)));
  }
  console.log(`\nchecks of the reports: ${codes.join(", ") || "none"}`);
} finally {
  core.close();
  await live.closeAll();
  if (isLive) {
    const database = new DatabaseSync(databasePath, { readOnly: true });
    const sessions = database.prepare("SELECT backend_id AS backendId, provider_session_id AS sessionId FROM agent_sessions WHERE provider_session_id IS NOT NULL").all() as unknown as { backendId: BackendId; sessionId: string }[];
    database.close();
    for (const { backendId, sessionId } of sessions) await forget(backendId, folder, sessionId);
    console.log("today", ledger!.today());
  }
  ledger?.close();
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
