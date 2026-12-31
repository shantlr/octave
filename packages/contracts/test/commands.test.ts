import { expect, test } from "vitest";
import { InvalidCommandError, maxDesignLength, maxMessageLength, maxNoteLength, parseCommand, pathPattern } from "../src/index.ts";

test("runner installation accepts only named prerequisites and keeps terminal input separate", () => {
  const request = { type: "runner.setup", id: "host", session: "setup", agent: "system", action: "install" };
  const install = { ...request, packages: ["python3", "git", "npm"] };
  expect(parseCommand(install)).toEqual(install);
  for (const invalid of [request, { ...install, packages: ["other"] }, { ...install, input: "yes" },
    { ...install, agent: "codex" }, { ...request, action: "login" }]) {
    expect(() => parseCommand(invalid)).toThrow(InvalidCommandError);
  }
});

test("the storage folder of a runner is a full path or starts at home", () => {
  const save = (folder: unknown) => parseCommand({ type: "runner.save-storage", id: "host", folder });
  expect(parseCommand({ type: "runner.storage", id: "host" })).toEqual({ type: "runner.storage", id: "host" });
  for (const folder of ["/data/octave", "/data", "~/work", "/mnt/two words"]) expect(save(folder)).toEqual({ type: "runner.save-storage", id: "host", folder });
  for (const folder of ["", "/", "~", "~/", "work/octave", "~other/work", "//data", "/data\nnext", "/" + "a".repeat(1024), 1, null]) expect(() => save(folder)).toThrow(InvalidCommandError);
});

test("valid commands pass unchanged", () => {
  const commands = [
    { type: "workspace.get" },
    { type: "sidebar.order", projectId: "p", discussionIds: ["b", "a"] },
    { type: "draft.save", discussionId: "d", text: "" },
    { type: "draft.get", discussionId: "d" },
    { type: "prompt.get", place: { type: "discussion", projectId: "p" } },
    { type: "prompt.save", place: { type: "quick-fix", projectId: "p", discussionId: null }, text: "" },
    { type: "prompt.move", place: { type: "implementation", projectId: "p" }, discussionId: "d", text: "x" },
    { type: "message.submit", discussionId: "d", submissionId: "s", text: "Hello", selection: { backendId: "b", modelId: null, thinkingId: "high" } },
    { type: "model.pin", model: { backendId: "b", modelId: "m" }, isPinned: true },
    { type: "run.cancel", runId: "r" },
    { type: "activity.list", runId: "r" },
    { type: "activity.detail", runId: "r", actionId: "1" },
    { type: "usage.get", runId: "r" },
    { type: "inventory.get", discussionId: "d", backendId: "codex" },
    { type: "request.answer", runId: "r", requestId: "q", decision: "deny" },
    { type: "discussion.note", discussionId: "d", note: "First\nSecond" },
    { type: "discussion.note", discussionId: "d", note: "" },
    { type: "link.open", address: "https://example.com/a?b=c#d" },
    { type: "link.open", address: "mailto:a@example.com" },
    { type: "idea.save", ideaId: "i", projectId: "p", text: "", source: { discussionId: "d", entryId: null, quote: "", start: null } },
    { type: "idea.capture", ideaId: "i", projectId: "p", text: "x" },
    { type: "prompt.save", place: { type: "idea", projectId: "p" }, text: "x" },
    { type: "idea.start", discussionId: "d", projectId: "p", ideaIds: ["b", "a"] },
    { type: "suggestion.save", projectId: "p", items: [{ suggestionId: "s", ideaId: "i" }] },
    { type: "ideas.resize", width: 300 },
    { type: "design.add", revisionId: "r", discussionId: "d", title: "T", html: "<p>", source: { kind: "paste" }, place: { type: "iterate", baseId: "b" } },
    { type: "design.add", revisionId: "r", discussionId: "d", title: "T", html: "<p>", source: { kind: "paste" }, place: { type: "separate" } },
    { type: "phone-size.save", size: { id: "s", name: "Small phone", width: 1, height: 10_000 } },
    { type: "phone-size.remove", sizeId: "s" },
    { type: "question-pane.resize", side: "width", size: 300 },
    { type: "question-pane.resize", side: "height", size: 170 },
    { type: "design.set-aside", revisionId: "r", isSetAside: true },
    { type: "design.export", fileName: "Prices-A2.html", html: "<p>" },
    // The exported page of a design at the limit is longer than the design.
    { type: "design.export", fileName: "a.html", html: "x".repeat(maxDesignLength + 500) },
  ];
  for (const command of commands) expect(parseCommand(command)).toEqual(command);
});

test.each(["file:///Applications/Calculator.app", "javascript:alert(1)", "data:text/html,x", "vscode://file/x", "smb://host/share", "/etc/hosts", "example.com", "", 1, null, `https://example.com/${"a".repeat(8000)}`])("only web and mail addresses can be opened, not %s", (address) => {
  expect(() => parseCommand({ type: "link.open", address })).toThrow(InvalidCommandError);
});

test("a note loses the space around it and has a limit", () => {
  const note = (text: string) => parseCommand({ type: "discussion.note", discussionId: "d", note: text });
  expect(note("  Ask first \n")).toEqual({ type: "discussion.note", discussionId: "d", note: "Ask first" });
  expect(note(" \n ")).toEqual({ type: "discussion.note", discussionId: "d", note: "" });
  expect(note("a".repeat(maxNoteLength))).toBeTruthy();
  expect(() => note("a".repeat(maxNoteLength + 1))).toThrow(InvalidCommandError);
});

test("text loses characters that the database cannot return", () => {
  expect(parseCommand({ type: "draft.save", discussionId: "d", text: "a\0b" })).toEqual({ type: "draft.save", discussionId: "d", text: "ab" });
});

test.each([
  null,
  "workspace.get",
  [],
  {},
  { type: "database.query", sql: "SELECT 1" },
  { type: "model.pin", model: { backendId: "b", modelId: null }, isPinned: true },
  { type: "model.pin", model: { backendId: "b", modelId: "m", thinkingId: null }, isPinned: true },
  { type: "model.pin", model: { backendId: "b", modelId: "m" }, isPinned: 1 },
  { type: "workspace.get", path: "/" },
  { type: "draft.save", discussionId: "d" },
  { type: "prompt.get", place: { type: "message", projectId: "p" } },
  { type: "prompt.get", place: { type: "discussion", projectId: "p", discussionId: "d" } },
  { type: "prompt.get", place: { type: "quick-fix", projectId: "p" } },
  { type: "prompt.save", place: { type: "discussion", projectId: "p" }, text: "x".repeat(maxMessageLength + 1) },
  { type: "draft.save", discussionId: "", text: "x" },
  { type: "draft.save", discussionId: "x".repeat(201), text: "x" },
  { type: "draft.save", discussionId: "d", text: "x".repeat(maxMessageLength + 1) },
  { type: "message.submit", discussionId: "d", submissionId: "s", text: "  ", selection: { backendId: "b", modelId: null, thinkingId: null } },
  { type: "message.submit", discussionId: "d", submissionId: "s", text: "Hello" },
  { type: "message.submit", discussionId: "d", submissionId: "s", text: "Hello", selection: { backendId: "b", modelId: null } },
  { type: "request.answer", runId: "r", requestId: "q", decision: "always" },
  { type: "draft.save", discussionId: "d\0", text: "" },
  { type: "activity.detail", runId: "r" },
  { type: "activity.list", runId: "r", actionId: "1" },
  { type: "usage.get" },
  { type: "inventory.get", discussionId: "d" },
  { type: "usage.get", runId: "r", scope: "everything" },
  { type: "sidebar.order", projectId: "p", discussionIds: ["a", ""] },
  { type: "sidebar.resize", width: 199 },
  { type: "sidebar.resize", width: 250.5 },
  { type: "commit-details.resize", width: 241 },
  { type: "file-pane.resize", part: "pane", width: 279 },
  { type: "file-pane.resize", part: "tree", width: 481 },
  { type: "file-pane.resize", part: "other", width: 300 },
  { type: "review.locate", discussionId: "d", path: "" },
  { type: "review.folder", discussionId: "d", path: "a\0b" },
  { type: "commit-details.resize", width: 1201 },
  { type: "commit-details.resize", width: 300.5 },
  { type: "idea.save", ideaId: "i", projectId: "p", text: "x" },
  { type: "idea.save", ideaId: "i", projectId: "p", text: "x", source: { discussionId: "d", entryId: null, quote: "", start: -1 } },
  { type: "idea.capture", ideaId: "i", projectId: "p", text: "x", source: null },
  { type: "idea.start", discussionId: "d", projectId: "p", ideaIds: [] },
  { type: "suggestion.save", projectId: "p", items: [{ suggestionId: "s", ideaId: "i" }, { suggestionId: "t", ideaId: "i" }] },
  { type: "ideas.resize", width: 1000 },
  { type: "design.add", revisionId: "r", discussionId: "d", title: "T", html: " ", source: { kind: "paste" }, place: { type: "separate" } },
  { type: "design.add", revisionId: "r", discussionId: "d", title: " ", html: "<p>", source: { kind: "paste" }, place: { type: "separate" } },
  { type: "design.add", revisionId: "r", discussionId: "d", title: "T", html: "x".repeat(maxDesignLength + 1), source: { kind: "paste" }, place: { type: "separate" } },
  { type: "design.add", revisionId: "r", discussionId: "d", title: "T", html: "<p>", source: { kind: "branch" }, place: { type: "separate" } },
  // HTML in a reply is code, and never becomes a design.
  { type: "design.add", revisionId: "r", discussionId: "d", title: "T", html: "<p>", source: { kind: "reply", entryId: "e", block: 0 }, place: { type: "separate" } },
  { type: "design.add", revisionId: "r", discussionId: "d", title: "T", html: "<p>", source: { kind: "paste" }, place: { type: "iterate" } },
  { type: "design.set-aside", revisionId: "r", isSetAside: "yes" },
  { type: "design.export", fileName: "../a.html", html: "<p>" },
  { type: "design.export", fileName: "a.app", html: "<p>" },
  { type: "studio.resize", width: 10 },
  { type: "question-pane.resize", side: "width", size: 299 },
  { type: "question-pane.resize", side: "height", size: 1601 },
  { type: "question-pane.resize", side: "depth", size: 300 },
  { type: "phone-size.save", size: { id: "s", name: "  ", width: 390, height: 844 } },
  { type: "phone-size.save", size: { id: "s", name: "x".repeat(61), width: 390, height: 844 } },
  { type: "phone-size.save", size: { id: "s", name: "Phone", width: 0, height: 844 } },
  { type: "phone-size.save", size: { id: "s", name: "Phone", width: 390.5, height: 844 } },
  { type: "phone-size.save", size: { id: "s", name: "Phone", width: 390, height: 10_001 } },
  { type: "phone-size.save", size: { id: "s", name: "Phone", width: 390 } },
  { type: "phone-size.remove" },
])("invalid command %# is refused", (command) => {
  expect(() => parseCommand(command)).toThrow(InvalidCommandError);
});

test("only a check that the user asked for leaves out a recent one", () => {
  expect(parseCommand({ type: "catalog.refresh" })).toEqual({ type: "catalog.refresh" });
  expect(parseCommand({ type: "catalog.refresh", force: true })).toEqual({ type: "catalog.refresh", force: true });
  for (const force of [false, "true", 1]) expect(() => parseCommand({ type: "catalog.refresh", force })).toThrow(InvalidCommandError);
});

test("a window says what its first screen shows", () => {
  for (const shows of ["workspace", "error"]) expect(parseCommand({ type: "window.ready", shows })).toEqual({ type: "window.ready", shows });
  for (const command of [{ type: "window.ready" }, { type: "window.ready", shows: "nothing" }, { type: "window.ready", shows: "workspace", more: 1 }]) expect(() => parseCommand(command)).toThrow(InvalidCommandError);
});

test("paths in prose start at the home folder or the root where they are written so", () => {
  const paths = (text: string) => [...text.matchAll(pathPattern)].map(([path]) => path);
  expect(paths("Saved to ~/Downloads/backup.sql and /tmp/a.log, see ./src/a.ts:4.")).toEqual(["~/Downloads/backup.sql", "/tmp/a.log", "./src/a.ts:4"]);
  expect(paths("I changed total.test.ts:3 and src/app.config.json.")).toEqual(["total.test.ts:3", "src/app.config.json"]);
  expect(paths("Use version 1.2.3 of www.example.com.")).toEqual([]);
  // Never a part that means another place.
  expect(paths("old~/Downloads/backup.sql")).toEqual([]);
});
