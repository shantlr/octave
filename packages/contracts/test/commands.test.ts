import { expect, test } from "vitest";
import { InvalidCommandError, maxDesignLength, maxMessageLength, maxNoteLength, parseCommand, pathPattern } from "../src/index.ts";

test("runner installation accepts only named prerequisites and keeps terminal input separate", () => {
  const request = { type: "runner.setup", id: "host", session: "setup", agent: "system", action: "install" };
  const install = { ...request, packages: ["python3", "git", "npm"] };
  expect(parseCommand(install)).toEqual(install);
  const builds = { ...request, packages: ["make", "g++", "xvfb"] };
  expect(parseCommand(builds)).toEqual(builds);
  // Nobody approves the optional packages together with the required ones.
  for (const invalid of [request, { ...install, packages: ["git", "make"] }, { ...install, packages: ["other"] }, { ...install, input: "yes" },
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
    { type: "draft.save", discussionId: "d", text: "" },
    { type: "draft.get", discussionId: "d" },
    { type: "prompt.save", place: { type: "quick-fix", projectId: "p", discussionId: null }, text: "" },
    { type: "prompt.move", place: { type: "implementation", projectId: "p" }, discussionId: "d", text: "x" },
    { type: "message.submit", discussionId: "d", submissionId: "s", text: "Hello", selection: { backendId: "b", modelId: null, thinkingId: "high" } },
    { type: "run.cancel", runId: "r" },
    { type: "discussion.note", discussionId: "d", note: "First\nSecond" },
    { type: "discussion.note", discussionId: "d", note: "" },
    { type: "link.open", address: "https://example.com/a?b=c#d" },
    { type: "link.open", address: "mailto:a@example.com" },
    { type: "prompt.save", place: { type: "idea", projectId: "p" }, text: "x" },
    { type: "design.add", revisionId: "r", discussionId: "d", title: "T", html: "<p>", source: { kind: "paste" }, place: { type: "iterate", baseId: "b" } },
    { type: "phone-size.save", size: { id: "s", name: "Small phone", width: 1, height: 10_000 } },
    { type: "question-pane.resize", side: "height", size: 170 },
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

test("only an object with the name of a command is one", () => {
  for (const value of [null, "workspace.get", [], {}, { type: "database.query", sql: "SELECT 1" }]) expect(() => parseCommand(value), JSON.stringify(value)).toThrow(InvalidCommandError);
});

const selection = { backendId: "b", modelId: null, thinkingId: null };
const design = { type: "design.add", revisionId: "r", discussionId: "d", title: "T", html: "<p>", source: { kind: "paste" }, place: { type: "separate" } };
const phone = { id: "s", name: "Phone", width: 390, height: 844 };

// Each change breaks a command that works. So a refusal is about the change, and a renamed command fails here.
test.each<[{ type: string; [field: string]: unknown }, ...object[]]>([
  [{ type: "usage.history" }, { path: "/" }],
  [{ type: "workspace.get" }, { path: "/" }],
  [{ type: "model.pin", model: { backendId: "b", modelId: "m" }, isPinned: true },
    { model: { backendId: "b", modelId: null } }, { model: { backendId: "b", modelId: "m", thinkingId: null } }, { isPinned: 1 }],
  [{ type: "draft.save", discussionId: "d", text: "x" },
    { text: undefined }, { text: "x".repeat(maxMessageLength + 1) }, { discussionId: "" }, { discussionId: "x".repeat(201) }, { discussionId: "d\0" }],
  [{ type: "prompt.get", place: { type: "discussion", projectId: "p" } },
    { place: { type: "message", projectId: "p" } }, { place: { type: "discussion", projectId: "p", discussionId: "d" } }, { place: { type: "quick-fix", projectId: "p" } }],
  [{ type: "prompt.save", place: { type: "discussion", projectId: "p" }, text: "x" }, { text: "x".repeat(maxMessageLength + 1) }],
  [{ type: "message.submit", discussionId: "d", submissionId: "s", text: "Hello", selection },
    { text: "  " }, { selection: undefined }, { selection: { backendId: "b", modelId: null } }],
  [{ type: "request.answer", runId: "r", requestId: "q", decision: "deny" }, { decision: "always" }],
  [{ type: "activity.detail", runId: "r", actionId: "1" }, { actionId: undefined }],
  [{ type: "activity.list", runId: "r" }, { actionId: "1" }],
  [{ type: "usage.get", runId: "r" }, { runId: undefined }, { scope: "everything" }],
  [{ type: "inventory.get", discussionId: "d", backendId: "codex" }, { backendId: undefined }],
  [{ type: "sidebar.order", projectId: "p", discussionIds: ["b", "a"] }, { discussionIds: ["a", ""] }],
  [{ type: "projects.order", projectIds: ["b", "a"] }, { projectIds: ["a", ""] }, { projectIds: "a" }],
  [{ type: "sidebar.resize", width: 200 }, { width: 199 }, { width: 250.5 }],
  [{ type: "commit-details.resize", width: 242 }, { width: 241 }, { width: 1201 }, { width: 300.5 }],
  [{ type: "file-pane.resize", part: "pane", width: 280 }, { width: 279 }, { part: "other" }],
  [{ type: "file-pane.resize", part: "tree", width: 480 }, { width: 481 }],
  [{ type: "experiment-pane.resize", width: 280 }, { width: 279 }, { width: 4097 }, { width: 300.5 }, { width: "300" }],
  [{ type: "experiment-pane.resize", width: null }, { width: undefined }],
  [{ type: "review.locate", discussionId: "d", path: "src/a.ts" }, { path: "" }],
  [{ type: "review.locate", discussionId: "d", path: "src/a.ts", isOpened: true }, { isOpened: false }],
  [{ type: "review.folder", discussionId: "d", path: "src" }, { path: "a\0b" }],
  [{ type: "idea.save", ideaId: "i", projectId: "p", text: "", source: { discussionId: "d", entryId: null, quote: "", start: null } },
    { source: undefined }, { source: { discussionId: "d", entryId: null, quote: "", start: -1 } }],
  [{ type: "idea.capture", ideaId: "i", projectId: "p", text: "x" }, { source: null }],
  [{ type: "idea.start", discussionId: "d", projectId: "p", ideaIds: ["b", "a"] }, { ideaIds: [] }],
  [{ type: "idea.remove", ideaId: "i", canUndo: true }, { canUndo: undefined }, { canUndo: "yes" }],
  [{ type: "idea.forget", ideaIds: ["a"] }, { ideaIds: [] }],
  [{ type: "idea.discard-files", attachmentIds: ["4a1f0e2e-2d7f-4efb-8db9-7438c19bb999"] }, { attachmentIds: ["../notes"] }, { attachmentIds: [] }],
  [{ type: "suggestion.save", projectId: "p", items: [{ suggestionId: "s", ideaId: "i" }] },
    { items: [{ suggestionId: "s", ideaId: "i" }, { suggestionId: "t", ideaId: "i" }] }],
  [{ type: "ideas.resize", width: 300 }, { width: 1000 }],
  // HTML in a reply is code, and never becomes a design.
  [design, { source: { kind: "reply", entryId: "e", block: 0 } }, { source: { kind: "branch" } }, { place: { type: "iterate" } },
    { title: " " }, { html: " " }, { html: "x".repeat(maxDesignLength + 1) }],
  [{ type: "design.set-aside", revisionId: "r", isSetAside: true }, { isSetAside: "yes" }],
  [{ type: "design.export", fileName: "Prices-A2.html", html: "<p>" }, { fileName: "../a.html" }, { fileName: "a.app" }],
  [{ type: "studio.resize", width: 620 }, { width: 10 }],
  [{ type: "question-pane.resize", side: "width", size: 300 }, { size: 299 }, { side: "depth" }],
  [{ type: "question-pane.resize", side: "height", size: 1600 }, { size: 1601 }],
  [{ type: "phone-size.save", size: phone },
    { size: { ...phone, name: "  " } }, { size: { ...phone, name: "x".repeat(61) } }, { size: { ...phone, width: 0 } }, { size: { ...phone, width: 390.5 } }, { size: { ...phone, height: 10_001 } }, { size: { ...phone, height: undefined } }],
  [{ type: "phone-size.remove", sizeId: "s" }, { sizeId: undefined }],
])("$type is refused once a part of it is wrong", (command, ...changes) => {
  expect(parseCommand(command)).toEqual(command);
  for (const change of changes) expect(() => parseCommand({ ...command, ...change }), JSON.stringify(change).slice(0, 200)).toThrow(InvalidCommandError);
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
