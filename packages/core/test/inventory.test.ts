import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentCatalog, SessionInventory } from "@octave/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentMessage } from "../src/agent.ts";
import { Core } from "../src/core.ts";
import { fixtureIds, scenarios } from "../src/scenarios.ts";
import { databasePath } from "./support/database.ts";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-inventory-"));
});
afterEach(() => rmSync(folder, { recursive: true }));

const { diagnostics } = fixtureIds;
type Agent = "claude-code" | "codex";
const backend = (id: string) => ({ id, name: id, kind: "live" as const, availability: { status: "available" as const }, models: [], thinkingLevels: [], defaults: { modelId: null, thinkingId: null } });
const catalog: AgentCatalog = { backends: [backend("claude-code"), backend("codex")] };
const inventoryWith = (name: string): SessionInventory => ({ tools: { items: [{ name, source: "agent" }], gaps: ["built-in-configured"] }, skills: { items: [], gaps: [] } });

function start() {
  let send!: (message: AgentMessage) => void;
  let sequence = 0;
  const events: string[] = [];
  const core = Core.start({
    databasePath: databasePath(folder),
    scenario: scenarios["busy-workspace"],
    record: () => {},
    onEvent: ({ type }) => events.push(type),
    agent: {
      catalog, onCatalogChange() {}, restoreCatalog() {}, refreshCatalog() {},
      connect(run, deliver) {
        if (run.origin === "user") [send, sequence] = [deliver, 0];
        return { answer() {}, cancel() {}, close() {} };
      },
    },
  });
  let count = 0;
  return {
    core,
    events,
    list: (backendId: Agent, discussionId: string = diagnostics) => core.handle({ type: "inventory.get", discussionId, backendId }),
    submit: (backendId: Agent) => core.handle({ type: "message.submit", discussionId: diagnostics, submissionId: `message-${++count}`, text: "Hello", selection: { backendId, modelId: null, thinkingId: null } }),
    opens: (providerSessionId: string) => send({ type: "session", sequence: ++sequence, providerSessionId, effective: null }),
    tells: (inventory: SessionInventory) => send({ type: "inventory", sequence: ++sequence, inventory }),
    ends: (failure?: "session-lost" | "start-failed") => send(failure ? { type: "failed", sequence: ++sequence, code: failure } : { type: "completed", sequence: ++sequence }),
  };
}

test("a list appears once the session tells it, stays after the reply, and survives a restart", () => {
  const { core, events, list, submit, opens, tells, ends } = start();
  expect(list("codex")).toEqual({ status: "not-started" });
  submit("codex");
  expect(list("codex")).toEqual({ status: "starting" });
  opens("one");
  expect(list("codex")).toEqual({ status: "starting" });
  tells(inventoryWith("Read"));
  expect(events).toContain("inventory.changed");
  expect(list("codex")).toEqual({ status: "loaded", inventory: inventoryWith("Read") });
  tells(inventoryWith("Write"));
  ends();
  core.close();
  const again = start();
  expect(again.list("codex")).toEqual({ status: "loaded", inventory: inventoryWith("Write") });
  expect(again.list("codex", "nowhere")).toEqual({ status: "rejected", reason: "unknown-discussion" });
  again.core.close();
});

test("another agent never gets the list of the one before, also after a switch back", () => {
  const { core, list, submit, opens, tells, ends } = start();
  submit("codex");
  opens("one");
  tells(inventoryWith("Codex tool"));
  ends();
  expect(list("claude-code")).toEqual({ status: "not-started" });
  submit("claude-code");
  expect(list("claude-code")).toEqual({ status: "starting" });
  expect(list("codex")).toEqual({ status: "not-started" });
  opens("two");
  tells(inventoryWith("Claude tool"));
  ends();
  submit("codex");
  // This is a session of its own, although the first one of Codex had told a list.
  expect(list("codex")).toEqual({ status: "starting" });
  core.close();
});

test("a session that never told a list, never started or is lost has none", () => {
  const { core, list, submit, opens, tells, ends } = start();
  submit("codex");
  ends("start-failed");
  expect(list("codex")).toEqual({ status: "not-started" });
  submit("codex");
  opens("one");
  ends();
  // As for every session from before this list existed.
  expect(list("codex")).toEqual({ status: "unrecorded" });
  submit("codex");
  tells(inventoryWith("Read"));
  ends("session-lost");
  expect(list("codex")).toEqual({ status: "not-started" });
  core.close();
});
