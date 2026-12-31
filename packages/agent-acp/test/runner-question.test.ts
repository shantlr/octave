import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RequestPermissionRequest, ToolCallUpdate } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { afterAll, beforeAll, expect, test } from "vitest";
import { runnerQuestion } from "../src/runner-question.ts";

// The shapes are those of the adapters.
let root: string;
let checkout: string;
let project: string;
let outside: string;

beforeAll(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "octave-question-")));
  [checkout, project, outside] = ["checkout", "project", "outside"].map((name) => join(root, name)) as [string, string, string];
  for (const path of [checkout, project, outside]) mkdirSync(path);
  symlinkSync(outside, join(checkout, "link"));
  symlinkSync(project, join(outside, "to-project"));
  symlinkSync(join(root, "nowhere"), join(checkout, "broken"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const request = (title: string, toolCall: Partial<ToolCallUpdate>) => ({ sessionId: "s", title, options: [], subject: { type: "tool_call", toolCall: { toolCallId: "t", ...toolCall } } }) as RequestPermissionRequest;
const cardOf = (backend: "claude-code" | "codex", title: string, call: Partial<ToolCallUpdate>, readOnly?: string) => runnerQuestion(request(title, call), backend, checkout, readOnly)?.card;
const claude = (name: string, rawInput: unknown, readOnly?: string) => cardOf("claude-code", name, { name, rawInput }, readOnly);
const edits = (paths: string[], readOnly?: string) => cardOf("codex", "Make edits?", { kind: "edit", title: "Edit files", ...(paths.length > 0 && { locations: paths.map((path) => ({ path })) }) }, readOnly);
const grant = (permissions: unknown, readOnly?: string) => cardOf("codex", "Grant permissions?", { name: "request_permissions", kind: "other", rawInput: { permissions, cwd: checkout, environmentId: null } }, readOnly);

test("an edit outside the checkout asks with every path, and shows where a link leads", () => {
  expect(claude("Write", { file_path: join(outside, "a.txt") })).toEqual({ title: `Edit ${outside}/a.txt`, detail: "Warning: outside the checkout. Only for this one edit." });
  expect(claude("Edit", { file_path: join(checkout, "link/a.txt") })?.detail).toContain(`Leads to ${outside}/a.txt`);
  const several = edits([join(checkout, "a.txt"), join(outside, "new/b.txt")]);
  expect(several?.title).toBe("Edit 2 files");
  expect(several?.detail).toContain(`${checkout}/a.txt\n${outside}/new/b.txt`);
});

test("protected files, the project of a discussion and edits without a clear target stay blocked", () => {
  expect(claude("Edit", { file_path: join(checkout, ".git/config") })).toBeUndefined();
  expect(claude("Write", { file_path: join(checkout, "broken") })).toBeUndefined();
  expect(claude("Write", {})).toBeUndefined();
  expect(edits([])).toBeUndefined();
  expect(edits([join(project, "a.ts")], project)).toBeUndefined();
  expect(edits([join(outside, "to-project/a.ts")], project)).toBeUndefined();
  expect(edits([join(outside, "a.ts"), join(project, "a.ts")], project)).toBeUndefined();
  expect(edits([join(outside, "a.ts")], project)).toBeDefined();
});

test("a read or search outside the checkout asks, and other tools stay blocked", () => {
  expect(claude("Read", { file_path: "/etc/hosts" })?.title).toBe("Read /etc/hosts");
  expect(claude("Grep", { path: outside, pattern: "key", glob: "*.ts" })).toEqual({ title: `Search in ${outside}`, detail: "Outside the checkout. Only for this one search.\nGrep: key\nFiles: *.ts" });
  expect(claude("Glob", { pattern: "/etc/**" })?.detail).toContain("Glob: /etc/**");
  expect(claude("Glob", { pattern: "../*" })).toBeDefined();
  expect(claude("Read", { file_path: join(checkout, "a.ts") })).toBeUndefined();
  expect(claude("Grep", { pattern: "../" })).toBeUndefined();
  expect(claude("WebFetch", { url: "https://example.com" })).toBeUndefined();
});

test("Codex asks about an address for one request", () => {
  const network = (title: string, more = {}) => cardOf("codex", "Allow network access?", { kind: "execute", title, rawInput: { command: "/bin/bash -lc 'pnpm install'", cwd: checkout, ...more } });
  expect(network("https network access to registry.example", { url: "https://registry.example" })).toEqual({ title: "Network access to registry.example", detail: `Only for this one request.\npnpm install\n${checkout}` });
  expect(network("socks5Tcp network access to db.example")?.title).toBe("Network access to db.example");
  expect(network("Run command")).toBeUndefined();
  expect(network("https network access to registry.example", { additionalPermissions: {} })).toBeUndefined();
});

test("more permissions ask with a line for each of them", () => {
  const file = (path: string, access = "write") => ({ access, path: { type: "path", path } });
  expect(cardOf("codex", "Run command?", { kind: "execute", rawInput: { command: "make", cwd: checkout, additionalPermissions: { network: { enabled: true }, fileSystem: { read: null, write: [outside], entries: [file(outside)] } } } })).toEqual({
    title: "make", detail: ["Runs in the sandbox, with more permissions for this one command:", "Network access to every address", `Read and edit ${outside}`, checkout].join("\n"),
  });
  const card = grant({ network: null, fileSystem: { read: [outside], write: null, entries: [{ access: "read", path: { type: "special", value: { kind: "root" } } }, { access: "write", path: { type: "glob_pattern", pattern: "/srv/*.log" } }] } });
  expect(card?.detail.split("\n")).toEqual([`Read ${outside}`, "Read every file on this machine", "Read and edit everything that matches /srv/*.log", "Every command can use them until the current turn of the agent ends."]);
});

test.each([
  ["nothing", { network: null, fileSystem: null }],
  ["a new kind of permission", { network: { enabled: true }, fileSystem: null, devices: ["camera"] }],
  ["an unknown place", { network: null, fileSystem: { entries: [{ access: "write", path: { type: "special", value: { kind: "unknown", path: "x", subpath: null } } }] } }],
  ["a relative path", { network: null, fileSystem: { read: ["etc"] } }],
  ["no list", { network: null, fileSystem: { read: "/etc" } }],
])("a request for %s stays blocked", (_, permissions) => expect(grant(permissions)).toBeUndefined());

test("no permission can open the project of a discussion for edits", () => {
  const entry = (path: unknown, access = "write") => ({ fileSystem: { entries: [{ access, path }] } });
  for (const path of [project, join(project, "src"), root, join(outside, "to-project")]) expect(grant({ fileSystem: { write: [path] } }, project)).toBeUndefined();
  expect(grant(entry({ type: "special", value: { kind: "root" } }), project)).toBeUndefined();
  expect(grant(entry({ type: "glob_pattern", pattern: `${root}/*/a` }), project)).toBeUndefined();
  expect(grant(entry({ type: "special", value: { kind: "root" } }, "read"), project)).toBeDefined();
  expect(grant({ fileSystem: { read: [project], write: [join(root, "outside")] } }, project)).toBeDefined();
});
