import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { Command } from "@octave/contracts";
import { revealFile, saveCopy } from "../src/main/session-files.ts";

test("a failed copy keeps the original and the destination and removes staging files", async () => {
  const folder = await mkdtemp(join(tmpdir(), "copies-"));
  try {
    const path = join(folder, "original");
    const destination = join(folder, "destination");
    await writeFile(path, "first");
    const { dev, ino, ctimeNs } = await stat(path, { bigint: true });
    const source = { path, identity: [dev, ino, ctimeNs].join(":") };
    await expect(saveCopy(source, path)).rejects.toThrow();
    expect(await readFile(path, "utf8")).toBe("first");
    await mkdir(destination);
    await expect(saveCopy(source, destination)).rejects.toThrow();
    await rm(destination, { recursive: true });
    await writeFile(destination, "keep");
    await writeFile(path, "changed");
    await expect(saveCopy(source, destination)).rejects.toThrow();
    expect(await readFile(destination, "utf8")).toBe("keep");
    expect((await readdir(folder)).sort()).toEqual(["destination", "original"]);
  } finally {
    await rm(folder, { recursive: true });
  }
});

test("Finder only comes up for something that is still there", async () => {
  const data = await mkdtemp(join(tmpdir(), "reveal-"));
  try {
    const shown: string[] = [];
    const asked: Command[] = [];
    let place: unknown = { status: "found", kind: "file", path: "/work/shop/run.sh", shown: "/work/shop/run.sh", isOutside: false };
    const core = { handle: async (command: Command) => { asked.push(command); return place; } } as unknown as Parameters<typeof revealFile>[0];
    const reveal = (file: Parameters<typeof revealFile>[2]) => revealFile(core, data, file, (path) => shown.push(path));
    const script = { type: "review.preview", discussionId: "discussion", path: "run.sh:3" } as const;

    expect(await reveal(script)).toEqual({ revealed: true });
    expect(asked).toEqual([{ type: "review.locate", discussionId: "discussion", path: "run.sh:3" }]);
    for (const status of ["missing", "ambiguous", "remote"]) {
      place = { status };
      expect(await reveal(script)).toEqual({ error: expect.any(String) });
    }
    expect(shown).toEqual(["/work/shop/run.sh"]);

    const attachment = { type: "attachment.load", attachmentId: "one", name: "notes.txt" } as Parameters<typeof revealFile>[2];
    expect(await reveal(attachment)).toEqual({ error: "The original is not there any more." });
    await mkdir(join(data, "attachments/one"), { recursive: true });
    await writeFile(join(data, "attachments/one/notes.txt"), "notes");
    expect(await reveal(attachment)).toEqual({ revealed: true });
    expect(shown.at(-1)).toBe(join(data, "attachments/one/notes.txt"));
  } finally {
    await rm(data, { recursive: true });
  }
});
