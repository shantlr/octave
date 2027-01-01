import { expect, test } from "vitest";
import { canStopPartway, effectOf, effectOfCommand } from "../src/effects.ts";
import { isConnectionProblem } from "../src/outage.ts";

test.each([
  ["ls -la", "none"],
  ["rg sidebar src | head -20", "none"],
  ["/bin/zsh -lc 'pnpm test --run sidebar'", "local"],
  ["pnpm test:fast && pnpm lint", "local"],
  ["npx vitest run", "local"],
  ["pnpm test 2>&1", "local"],
  ["git status; git commit -m 'Add sidebar'", "local"],
  ["/bin/ps -A -o pid,ucomm", "none"],
  ["/opt/tools/ps", "unknown"],
  ["git push", "unknown"],
  ["pnpm test && git push", "unknown"],
  ["pnpm publish", "unknown"],
  ["pnpm testing-tool", "unknown"],
  ["curl -X POST https://example.com", "unknown"],
  ["echo $(git push)", "unknown"],
  ["echo `git push`", "unknown"],
  ["cat <(git push)", "unknown"],
  ["ls\ngit push", "unknown"],
  ["ls & git push", "unknown"],
  ["TOKEN=1 pnpm test", "unknown"],
  ["", "unknown"],
])("%j is %s", (command, effect) => {
  expect(effectOfCommand(command)).toBe(effect);
});

test.each([
  ["echo one >> a.txt && touch /shop/b", true],
  ["pnpm install; git push", true],
  ["for file in a b; do cp $file /shop; done", true],
  ["touch /shop/b", false],
  ["cd src && ls; touch /shop/b", false],
  ["pnpm test && cp report.txt /shop", false],
])("%j can stop after a change: %s", (command, isPossible) => expect(canStopPartway(command)).toBe(isPossible));

test("a tool is judged by its kind, and a name that nobody knows is a doubt", () => {
  const call = (change: object) => ({ toolCallId: "1", ...change }) as Parameters<typeof effectOf>[0];
  expect(effectOf(call({ kind: "read" }), "codex")).toBe("none");
  expect(effectOf(call({ kind: "edit" }), "claude-code")).toBe("local");
  expect(effectOf(call({ kind: "other", name: "mcp__mail__send" }), "claude-code")).toBe("unknown");
  expect(effectOf(call({ kind: "execute", title: "Run the tests", rawInput: { command: "git push" } }), "claude-code")).toBe("unknown");
  expect(effectOf(call({ kind: "execute", title: "pnpm test" }), "claude-code")).toBe("unknown");
  expect(effectOf(call({ kind: "execute", title: "pnpm test" }), "codex")).toBe("local");
  expect(effectOf(call({}), "codex")).toBe("unknown");
});

test("only words about the connection count as one", () => {
  expect(isConnectionProblem("Internal error: API Error: Connection dropped (ECONNRESET). Check your network, then try again.")).toBe(true);
  expect(isConnectionProblem("API Error: Unable to connect to API (ENOTFOUND)")).toBe(true);
  expect(isConnectionProblem("API Error: 400 The request is not valid")).toBe(false);
  expect(isConnectionProblem("The tool lost its connection")).toBe(false);
  expect(isConnectionProblem(undefined)).toBe(false);
});
