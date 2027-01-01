import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
// @ts-expect-error A plugin of the linter, without types.
import { submitsNothing, waitsForNothing } from "../../../tools/renderer-lint.js";

const root = join(import.meta.dirname, "../../..");

function lint(file: string, button: string) {
  const folder = mkdtempSync(join(tmpdir(), "octave-lint-"));
  try {
    const path = join(folder, "apps/desktop/src/renderer", file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `export const Example = ({ isMain, save }) => ${button};\n`);
    writeFileSync(join(folder, ".oxlintrc.json"), JSON.stringify({ jsPlugins: [join(root, "tools/renderer-lint.js")], categories: { correctness: "off" }, rules: { "octave/submit-button": "error", "octave/waiting-button": "error" } }));
    const { status, stdout } = spawnSync(join(root, "node_modules/.bin/oxlint"), ["-c", join(folder, ".oxlintrc.json"), folder], { cwd: folder, encoding: "utf8" });
    return { status, stdout };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test("a primary button without the shared component is refused, and the message names the component", () => {
  for (const button of [
    `<button className="primary" onClick={save}>Save</button>`,
    `<button className="wide primary">Save</button>`,
    `<button className={isMain ? "primary" : "outline"}>Save</button>`,
    "<button className={`primary ${isMain}`}>Save</button>",
    `<Button className="primary" onClick={save}>Save</Button>`,
    `<form><button type="submit" className="primary">New idea</button></form>`,
  ]) {
    const { status, stdout } = lint("example.tsx", button);
    expect(status, button).toBe(1);
    expect(stdout.replaceAll(/\s+/g, " ")).toContain("Use SubmitButton from apps/desktop/src/renderer/ui/submit-button.tsx");
  }
});

test("other buttons and the listed exceptions pass", () => {
  expect(lint("example.tsx", `<button className="primary-look outline">Save</button>`).status).toBe(0);
  expect(lint("example.tsx", `<SubmitButton className="primary">Save</SubmitButton>`).status).toBe(0);
  expect(lint("ideas/ideas-view.tsx", `<button className="primary">New idea</button>`).status).toBe(0);
  expect(lint("ideas/ideas-view.tsx", `<button className="primary">Discuss selected</button>`).status).toBe(1);
});

test("a click that drops what it started is refused, and the message names the component", () => {
  for (const button of [`<button onClick={() => void save()}>Save</button>`, `<Button onClick={() => { void save(); }}>Save</Button>`, `<SubmitButton onClick={() => void save()}>Save</SubmitButton>`]) {
    const { status, stdout } = lint("example.tsx", button);
    expect(status, button).toBe(1);
    expect(stdout.replaceAll(/\s+/g, " ")).toContain("Return the promise to Button from apps/desktop/src/renderer/ui/button.tsx");
  }
  expect(lint("example.tsx", `<Button onClick={() => save()}>Save</Button>`).status).toBe(0);
  expect(lint("example.tsx", `<Row onToggle={() => void save()}>Save</Row>`).status).toBe(0);
  expect(lint("markdown.tsx", `<button onClick={() => void copy()}>Copy</button>`).status).toBe(0);
});

test("no exception outlives its button", () => {
  for (const [file, parts] of [submitsNothing, waitsForNothing].flatMap((list) => Object.entries(list as Record<string, string[]>))) {
    const source = readFileSync(join(root, "apps/desktop/src/renderer", file), "utf8");
    for (const part of parts) expect(source, file).toContain(part);
  }
});
