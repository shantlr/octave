import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { Command } from "@octave/contracts";
import { revealFile, saveCopy, sessionFile, videoResponse } from "../src/main/session-files.ts";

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

test("a file of a runner replaces the destination only once it is complete, and never twice at a time", async () => {
  const folder = await mkdtemp(join(tmpdir(), "runner-copies-"));
  try {
    const destination = join(folder, "report.csv");
    const staging = join(folder, "staging");
    await writeFile(destination, "before");
    await mkdir(staging);
    await writeFile(join(staging, "left-by-a-crash"), "half");
    type Fetched = { path: string; identity: string } | { problem: "offline" | "changing" } | { isCancelled: true } | { isUnwritable: true };
    /** What the core does with the file before it answers. */
    let fetch: (to: string) => Promise<Fetched>;
    const cancelled: string[] = [];
    const core = { handle: async (question: { type: string; to: string }) => {
      if (question.type === "session.source") return { isOnRunner: true };
      if (question.type === "session.fetch") return fetch(question.to);
      cancelled.push(question.to);
      return null;
    } } as unknown as Parameters<typeof sessionFile>[0];
    const names: string[] = [];
    let picked: string | undefined = destination;
    const ask = (action: "download" | "cancel") => sessionFile(core, folder, { type: "review.preview", discussionId: "d", path: "/runner/session/report.csv" }, action, { staging, reveal: () => {}, pick: async (name) => { names.push(name); return picked; } });
    const half = async (to: string) => writeFile(to, "after, but only ha");
    const nothingIsLeft = async (content: string) => {
      expect(await readFile(destination, "utf8")).toBe(content);
      expect(await readdir(staging)).toEqual([]);
      expect((await readdir(folder)).sort()).toEqual(["report.csv", "staging"]);
    };

    for (const outcome of [{ problem: "offline" }, { problem: "changing" }, { isUnwritable: true }, { isCancelled: true }] as const) {
      fetch = async (to) => { await half(to); return outcome; };
      expect(await ask("download")).toEqual("isCancelled" in outcome ? { saved: false } : { error: expect.any(String) });
      await nothingIsLeft("before");
    }
    fetch = async (to) => { await half(to); throw new Error("The core stopped"); };
    expect(await ask("download")).toEqual({ error: expect.any(String) });
    await nothingIsLeft("before");

    fetch = () => { throw new Error("Nobody chose a destination"); };
    picked = undefined;
    expect(await ask("download")).toEqual({ saved: false });
    picked = destination;

    const going = Promise.withResolvers<string>();
    const arrived = Promise.withResolvers<void>();
    fetch = async (to) => {
      going.resolve(to);
      await arrived.promise;
      await writeFile(to, "after");
      const { dev, ino, ctimeNs } = await stat(to, { bigint: true });
      return { path: to, identity: [dev, ino, ctimeNs].join(":") };
    };
    const first = ask("download");
    const to = await going.promise;
    expect(await ask("download")).toEqual({ error: "This file is already being saved." });
    await ask("cancel");
    expect(cancelled).toEqual([to]);
    arrived.resolve();
    expect(await first).toEqual({ saved: true });
    await nothingIsLeft("after");
    expect(new Set(names)).toEqual(new Set(["report.csv"]));
  } finally {
    await rm(folder, { recursive: true });
  }
});

test("a video of a runner plays from any place, in pieces of one version", async () => {
  const bytes = Buffer.from(Array.from({ length: 1_300_000 }, (_, index) => index % 251));
  let version = "1";
  let problem: "offline" | undefined;
  const offsets: number[] = [];
  const core = { handle: async (question: { type: string; offset: number; limit: number }) => {
    if (question.type === "session.source") return { isOnRunner: true };
    expect(question.type).toBe("session.part");
    if (problem) return { problem };
    offsets.push(question.offset);
    return { size: bytes.length, version, bytes: bytes.subarray(question.offset, question.offset + question.limit).toString("base64") };
  } } as unknown as Parameters<typeof sessionFile>[0];
  const open = () => sessionFile(core, "/none", { type: "review.preview", discussionId: "d", path: "/runner/clip.webm" }, "video", { staging: "/none", reveal: () => {}, pick: async () => undefined });
  const opened = await open();
  if (!("url" in opened)) throw new Error("No address");
  const ask = (range?: string) => videoResponse(core, "/none", new Request(opened.url, range ? { headers: { Range: range } } : {}));
  const body = async (response: Response) => Buffer.from(await response.arrayBuffer());

  const whole = await ask();
  expect([whole.status, whole.headers.get("Content-Type"), whole.headers.get("Content-Length")]).toEqual([200, "video/webm", "1300000"]);
  expect((await body(whole)).equals(bytes)).toBe(true);
  const rest = await ask("bytes=700000-");
  expect([rest.status, rest.headers.get("Content-Range")]).toEqual([206, "bytes 700000-1299999/1300000"]);
  expect((await body(rest)).equals(bytes.subarray(700_000))).toBe(true);
  expect((await body(await ask("bytes=10-19"))).equals(bytes.subarray(10, 20))).toBe(true);
  expect((await ask("bytes=1300000-")).status).toBe(416);

  // Whoever stops watching needs no more of it.
  offsets.length = 0;
  await (await ask()).body!.cancel();
  expect(offsets.length).toBeLessThan(3);

  const overtaken = await ask();
  version = "2";
  await expect(overtaken.arrayBuffer()).rejects.toThrow();
  problem = "offline";
  expect((await ask()).status).toBe(503);
  expect(await open()).toEqual({ error: expect.stringContaining("did not answer") });
});
