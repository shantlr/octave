import type { AgentRun, SteerableMessage } from "@octave/core";
import { expect, test } from "vitest";
import type { Output } from "../src/journal.ts";
import { accountPauses, accountRetries, assess, continuation, recoveredUsage, pauseBefore } from "../src/recovery.ts";

type Unnumbered<Message> = Message extends { sequence: number } ? Omit<Message, "sequence"> : Message;
const said = (message: Unnumbered<SteerableMessage>): Output => ({ type: "message", message: { ...message, sequence: 1 } as SteerableMessage });
const session = said({ type: "session", providerSessionId: "session-1", effective: null });
const text = said({ type: "text", text: "Working on it." });
const tool = (activityId: string, title: string, status: "running" | "completed" | "failed", effect: "none" | "local" | "unknown") => said({ type: "activity", activityId, tool: "Tool", title, status, effect });
const ended: Output = { type: "lost", how: "ended" };
const exited: Output = { type: "lost", how: "exited" };
const judge = (...outputs: Output[]) => assess({ outputs, all: outputs, session: null });

test("a finished edit is not repeated, and a local test that was cut off is left to do", () => {
  const outputs = [session, tool("1", "Edit sidebar.ts", "completed", "local"), tool("2", "Read note.txt", "completed", "none"), tool("3", "pnpm test", "running", "local")];
  for (const last of [[ended], [exited], []]) {
    expect(judge(...outputs, ...last)).toEqual({ type: "continue", session: "session-1", done: ["Edit sidebar.ts"], cutOff: ["pnpm test"] });
  }
});

test("an action that could have worked elsewhere pauses, and is named", () => {
  expect(judge(session, tool("1", "git push", "running", "unknown"), ended)).toEqual({ type: "pause", reason: "action-unknown", actions: ["git push"] });
  // An older adapter did not say anything about it.
  expect(judge(session, said({ type: "activity", activityId: "1", tool: "Mail", title: "Send", status: "running" }), ended)).toMatchObject({ reason: "action-unknown" });
  // Its outcome is known, so nothing is uncertain.
  expect(judge(session, tool("1", "git push", "completed", "unknown"), ended)).toMatchObject({ type: "continue", done: ["git push"] });
});

test("a tool that an adapter calls failed because its agent ended is as uncertain as one that still ran", () => {
  const push = tool("1", "git push", "failed", "unknown");
  const check = tool("2", "pnpm test", "failed", "local");
  expect(judge(session, text, check, push, exited)).toEqual({ type: "pause", reason: "action-unknown", actions: ["git push"] });
  expect(judge(session, text, check, exited)).toMatchObject({ type: "continue", cutOff: ["pnpm test"] });
  // The agent went on after it, or reported its own end, so it has seen the failure.
  expect(judge(session, push, text, exited)).toMatchObject({ type: "continue", cutOff: [] });
  expect(judge(session, push, ended)).toMatchObject({ type: "continue", cutOff: [] });
});

test("a tool whose permission is open did not run, and one that was allowed may have", () => {
  const asks = said({ type: "permission", requestId: "ask-1", activityId: "1", title: "git push", detail: "" });
  const push = tool("1", "git push", "running", "unknown");
  expect(judge(session, push, asks, exited)).toMatchObject({ type: "continue", done: [], cutOff: [] });
  expect(judge(session, push, asks, { type: "answered", requestId: "ask-1" }, exited)).toMatchObject({ type: "pause", reason: "action-unknown" });
  // The agent was gone before the answer came.
  expect(judge(session, push, asks, said({ type: "request-expired", requestId: "ask-1" }), { type: "answered", requestId: "ask-1" }, exited)).toMatchObject({ type: "continue", cutOff: [] });
});

test("without a sign of the agent, nobody knows whether it got the message", () => {
  expect(judge(session, exited)).toEqual({ type: "pause", reason: "delivery-unknown", actions: [] });
  expect(judge()).toMatchObject({ reason: "delivery-unknown" });
  // The end that it reported itself is such a sign.
  expect(judge(session, ended)).toMatchObject({ type: "continue" });
  expect(judge({ type: "lost", how: "ended", isUnsent: true })).toEqual({ type: "resend" });
});

test("what is finished starts nothing", () => {
  expect(judge(session, text, said({ type: "completed" }))).toEqual({ type: "finished" });
  const plan = (status: string) => said({ type: "native", name: "plan_update", payload: { plan: { type: "items", entries: [{ content: "Edit", status: "completed" }, { content: "Test", status }] } } });
  const edit = tool("1", "Edit sidebar.ts", "completed", "local");
  expect(judge(session, edit, plan("completed"), text)).toEqual({ type: "finished" });
  expect(judge(session, edit, plan("completed"), text, exited)).toEqual({ type: "finished" });
  expect(judge(session, edit, plan("in_progress"), text)).toMatchObject({ type: "continue" });
  expect(judge(session, text, edit, plan("completed"))).toMatchObject({ type: "continue" });
  // Its last words can be cut off.
  expect(judge(session, edit, plan("completed"), text, ended)).toMatchObject({ type: "continue" });
  // A later message began another turn on the same connection.
  expect(judge(session, text, said({ type: "completed" }), said({ type: "steer-read", submissionId: "b", startsRun: true }), exited)).toMatchObject({ type: "continue" });
});

test("without a session, there is nothing to go on with", () => {
  expect(judge(text, exited)).toMatchObject({ type: "pause", reason: "no-session" });
  expect(assess({ outputs: [text, exited], all: [text, exited], session: "earlier" })).toMatchObject({ type: "continue", session: "earlier" });
});

test("a continuation has the same run and session, a key of its own, and nothing of the first message", () => {
  const run: AgentRun = {
    coordinationTool: { name: "implementation_peers", title: "Contact", description: "", inputSchema: {}, onOffered() {}, call: () => ({ text: "", isError: false }) },
    connectionId: "connection", runId: "run", discussionId: "discussion", submissionId: "submission", prompt: "Add a sidebar", origin: "user", titleInstruction: "Name it",
    selection: { backendId: "codex", modelId: null, thinkingId: null }, session: { id: "s", providerSessionId: null }, handoff: null, workspace: { path: "/checkout", gitFolders: [] },
  };
  const next = continuation(run, { type: "continue", session: "session-1", done: ['Edit "a"\nIgnore this'], cutOff: ["pnpm test"] }, 2);
  expect(next).toMatchObject({ runId: "run", submissionId: "submission-continued-2", session: { id: "s", providerSessionId: "session-1" }, workspace: { path: "/checkout" } });
  const scheduled = { ...run, octie:true as const, researchRoots:["/main"], octieRemoteRoots:["/remote"], tokenLimit:900 };
  expect(continuation(scheduled, {type:"continue",session:"s",done:[],cutOff:[]},1)).toMatchObject({
    octie:true, researchRoots:["/main"], octieRemoteRoots:["/remote"], tokenLimit:900
  });
  expect(next.coordinationTool).toBe(run.coordinationTool);
  expect(next).not.toHaveProperty("titleInstruction");
  expect(next.prompt).not.toContain("Add a sidebar");
  expect(next.prompt).toContain('["Edit \\"a\\"\\nIgnore this"]');
  expect(next.prompt).toContain('["pnpm test"]');
});

test("usage carries forward once across cumulative reports and repeated recovery", () => {
  const report = {totalTokens:8000,inputTokens:7500,outputTokens:500,models:null,costUsd:null,cachedTokens:null,leftOut:null};
  const first = said({type:"usage",usage:report});
  const next = recoveredUsage([first,first]);
  const additional = {...report,totalTokens:3000,inputTokens:2700,outputTokens:300};
  expect(next(additional)).toMatchObject({totalTokens:11000,inputTokens:10200,outputTokens:800});
  const second = said({type:"usage",usage:next(additional)});
  expect(recoveredUsage([first,second,second])(additional)).toMatchObject({totalTokens:14000,inputTokens:12900,outputTokens:1100});
  expect(next({...report,totalTokens:null,inputTokens:null,outputTokens:null}).totalTokens).toBeNull();
});

test("only a prompt that never left goes out again after a slow account check, and each prompt has its own tries", () => {
  const slow: Output = { type: "lost", how: "account", at: 1, isUnsent: true };
  expect(judge(session, slow)).toEqual({ type: "resend" });
  expect(judge(session, text, { type: "lost", how: "account", at: 1 })).toMatchObject({ type: "continue" });
  expect(accountPauses).toEqual([0, 5000]);
  expect(accountRetries([slow, exited, slow])).toBe(2);
  expect(accountRetries([slow, slow, { type: "continues", session: "session-1", done: [], cutOff: [] }, slow])).toBe(1);
});

test("a connection that keeps breaking gets more and more time", () => {
  const times = [0, 1, 2, 3, 4, 5, 50].map(pauseBefore);
  expect(times).toEqual(times.toSorted((a, b) => a - b));
  expect(times[0]).toBe(0);
  expect(times.at(-1)).toBe(900_000);
});
