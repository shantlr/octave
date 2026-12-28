import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { maxExportLength } from "@octave/contracts";
import { Designs } from "../src/designs/designs.ts";
import { Store } from "../src/store.ts";
import { openBrainstorm, scanStudio, studioImages } from "../src/designs/workspace.ts";

test("Studio resolves relative dependencies within one discussion and skips links and incomplete revisions", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "studio-")));
  try {
    const projects = join(root, "projects");
    expect(() => openBrainstorm(projects, "..", "one")).toThrow();
    const workspace = openBrainstorm(projects, "atlas", "one");
    const studio = join(workspace, "studio");
    const dir = join(studio, "meter", "v2");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "design.json"), JSON.stringify({ title: "Meter", parent: "meter/v1" }));
    writeFileSync(join(dir, "index.html"), '<link rel="stylesheet" href="main.css"><img src="../../icon.png">');
    writeFileSync(join(dir, "main.css"), "body{background:url(../../icon.png)}");
    expect(scanStudio(workspace).pages).toEqual([]);
    writeFileSync(join(studio, "icon.png"), "image");
    const [page] = scanStudio(workspace).pages;
    expect(page).toMatchObject({ title: "Meter", path: "meter/v2", parent: "meter/v1" });
    expect(page!.html.match(/data:image\/png;base64/g)).toHaveLength(2);
    symlinkSync(join(studio, "icon.png"), join(dir, "link.png"));
    for (const src of ["link.png", "../../../outside.png", "https://example.invalid/icon.png"]) {
      writeFileSync(join(dir, "index.html"), `<img src="${src}">`);
      expect(scanStudio(workspace).pages).toEqual([]);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("interactive images share the Studio file boundary, formats and remaining page budget", () => {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "studio-")));
  try {
    const dir = join(workspace, "studio");
    mkdirSync(dir);
    writeFileSync(join(workspace, "outside.png"), "secret");
    writeFileSync(join(dir, "a b.jpg"), "one");
    writeFileSync(join(dir, "second.svg"), "two");
    writeFileSync(join(dir, "unsupported.bmp"), "bmp");
    writeFileSync(join(dir, ".hidden.png"), "hidden");
    writeFileSync(join(dir, "large.gif"), Buffer.alloc(maxExportLength + 1));
    symlinkSync(join(dir, "second.svg"), join(dir, "link.png"));
    const image = studioImages(workspace, maxExportLength - 32);
    for (const name of ["../outside.png", "%2e%2e%2foutside.png", "link.png", ".hidden.png", "unsupported.bmp", "large.gif"]) {
      expect(() => image(name)).toThrow();
    }
    expect(image("a%20b.jpg")).toEqual({ type: "jpeg", data: Buffer.from("one") });
    expect(image("a%20b.jpg").type).toBe("jpeg");
    expect(() => image("second.svg")).toThrow("Oversize preview");
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test("the index follows corrected parents, rejects cycles and distinguishes incomplete edits from deletion", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "studio-")));
  const store = new Store(":memory:");
  try {
    store.addProject({ id: "p", name: "Sample", color: "#000", agentOverride: null }, 0);
    store.addDiscussion({ id: "d", homeProjectId: "p", title: "Test", isTitleProvisional: false, linkedProjectIds: [], closedAt: null, agent: null });
    const projectsFolder = join(root, "projects");
    const workspace = openBrainstorm(projectsFolder, "p", "d");
    const designs = new Designs({ projectsFolder, store, accept: work => {
      store.transaction(work);
      return { status: "accepted" };
    } });
    const sync = (final = true) => designs.sync("d", scanStudio(workspace), final);
    const dir = (path: string) => join(workspace, "studio", path);
    const page = (path: string, parent?: string) => {
      mkdirSync(dir(path), { recursive: true });
      writeFileSync(join(dir(path), "design.json"), JSON.stringify({ title: path, parent }));
      writeFileSync(join(dir(path), "index.html"), '<script src="main.js"></script>');
      writeFileSync(join(dir(path), "main.js"), "document.title = 'Demo'");
    };
    page("tree/v1");
    page("tree/v2");
    sync();
    const [one, two] = store.designs.snapshot().revisions;
    expect(designs.find(two!.id)?.label).toBe("B1");
    page("tree/v2", "tree/v1");
    sync();
    expect(designs.find(two!.id)).toMatchObject({ label: "A2", parentId: one!.id });
    page("tree/v1", "tree/v2");
    sync();
    expect(store.designs.snapshot().invalidStudioPaths?.["d"]).toHaveLength(2);
    expect(designs.find(one!.id)?.parentId).toBeNull();
    page("tree/v1");
    sync();
    const branch = () => designs.handle({ type: "design.branch", revisionId: "branch", fromId: two!.id });
    const result = branch();
    expect(branch()).toEqual(result);
    if (!result || result.status !== "accepted" || !("revisionId" in result)) throw new Error("Missing branch");
    const copy = designs.find(result.revisionId)!;
    expect(copy).toMatchObject({ html: designs.find(two!.id)?.html, parentId: two!.id, label: "B1" });
    const branchPath = dir(copy.studio!.path);
    writeFileSync(join(branchPath, "main.js"), "document.title = 'Branch'");
    sync();
    expect(designs.find(copy.id)?.html).not.toBe(designs.find(two!.id)?.html);
    designs.handle({ type: "design.approve", revisionId: copy.id, approvalId: "mark" });
    writeFileSync(join(branchPath, "design.json"), "{");
    sync();
    expect(designs.find(copy.id)?.isApproved).toBe(true);
    expect(store.designs.snapshot().invalidStudioPaths?.["d"]).toEqual([copy.studio!.path]);
    rmSync(branchPath, { recursive: true });
    sync(false);
    expect(designs.find(copy.id)).toBeDefined();
    sync();
    expect(designs.find(copy.id)).toBeUndefined();
    expect(store.designs.snapshot().approvals).toEqual([]);
    rmSync(dir("tree"), { recursive: true });
    sync();
    expect(store.designs.snapshot()).toMatchObject({ directions: [], revisions: [], approvals: [] });
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
