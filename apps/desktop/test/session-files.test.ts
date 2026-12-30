import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { saveCopy } from "../src/main/session-files.ts";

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
