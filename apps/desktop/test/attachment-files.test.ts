import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { pdfAddress, pdfResponse, previewAttachment, saveAttachment } from "../src/main/attachment-files.ts";

let data: string;
beforeEach(async () => { data = await mkdtemp(join(tmpdir(), "octave-previews-")); });
afterEach(() => rm(data, { recursive: true }));

const save = (name: string, content: string | Buffer) => saveAttachment(data, name, Buffer.from(content as string));

test("a file that cannot be stored leaves nothing behind", async () => {
  await expect(saveAttachment(data, "missing/folder.txt", new Uint8Array(1))).rejects.toThrow();
  expect(await readdir(join(data, "attachments"))).toEqual([]);
});

test("a preview is a picture, text, a PDF or nothing, by what the file holds", async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
  expect(await previewAttachment(data, await save("drawing.svg", svg))).toMatchObject({ type: "image", mediaType: "image/svg+xml" });
  expect(await previewAttachment(data, await save("notes.md", "# Café"))).toEqual({ type: "text", bytes: 7, text: "# Café", isCut: false });
  expect(await previewAttachment(data, await save("empty.txt", ""))).toMatchObject({ type: "text", text: "" });
  expect(await previewAttachment(data, await save("data.bin", Buffer.from([1, 0, 2])))).toEqual({ type: "other", bytes: 3 });
  expect(await previewAttachment(data, await save("old.txt", Buffer.from([0xe9, 0x20])))).toEqual({ type: "other", bytes: 2 });
  // The cut goes through the last character.
  const long = await previewAttachment(data, await save("long.txt", `${"x".repeat(99_999)}é${"y".repeat(50)}`));
  expect(long).toMatchObject({ type: "text", isCut: true, text: "x".repeat(99_999) });
});

test("a PDF is only served from the files of the profile, and only when it is one", async () => {
  const report = await save("a #1 report.pdf", "%PDF-1.4 content");
  const preview = await previewAttachment(data, report);
  if (preview.type !== "pdf") throw new Error("Not a PDF");
  expect(pdfAddress(`${preview.address}#toolbar=0`)).toEqual({ id: report.id, name: report.name });
  const response = await pdfResponse(data, preview.address);
  expect([response.status, response.headers.get("Content-Type"), await response.text()]).toEqual([200, "application/pdf", "%PDF-1.4 content"]);
  const page = await save("page.pdf", "<script>alert(1)</script>");
  expect((await pdfResponse(data, `octave-pdf://attachment/${page.id}/page.pdf`)).status).toBe(403);
  for (const url of ["https://example.com/a.pdf", `octave-pdf://attachment/${report.id}/..%2F..%2Fsecret`, "octave-pdf://attachment/../secret", `octave-pdf://attachment/${report.id}/%`]) {
    expect(pdfAddress(url), url).toBeUndefined();
    expect((await pdfResponse(data, url)).status).toBe(404);
  }
});

test("a file that is gone or a link is missing", async () => {
  const file = await save("notes.txt", "x");
  await writeFile(join(data, "secret"), "secret");
  await mkdir(join(data, "attachments", "b"));
  await symlink(join(data, "secret"), join(data, "attachments", file.id, "link.txt"));
  expect(await previewAttachment(data, { id: file.id, name: "link.txt" })).toEqual({ type: "missing" });
  expect(await previewAttachment(data, { id: file.id, name: "other.txt" })).toEqual({ type: "missing" });
});
