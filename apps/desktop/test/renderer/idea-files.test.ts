import { attachment, maxAttachmentBytes, type Attachment } from "@octave/contracts";
import { afterEach, expect, test, vi } from "vitest";
import { filesSettled, importFiles } from "../../src/renderer/ideas/idea-files.ts";

afterEach(() => vi.unstubAllGlobals());

const file = (name: string, size = 1) => ({ name, size, arrayBuffer: async () => new ArrayBuffer(1) }) as unknown as File;

function disk() {
  const discarded: string[] = [];
  let count = 0;
  const save = vi.fn(async (name: string) => {
    if (name.startsWith("bad")) throw new Error("No");
    return attachment(`00000000-0000-4000-8000-${String(++count).padStart(12, "0")}`, name);
  });
  vi.stubGlobal("window", { octave: { saveAttachment: save, ideas: { discardFiles: async (ids: string[]) => void discarded.push(...ids) } } });
  return { save, discarded };
}

test("files that fail are named, and the others are attached", async () => {
  const { save, discarded } = disk();
  const added: Attachment[] = [];
  const work = importFiles("one", [file("a:b.png"), file("film.mov", maxAttachmentBytes + 1), file("bad.txt")], async (files) => void added.push(...files));
  const problem = filesSettled("one");
  await work;
  expect(added.map(({ name }) => name)).toEqual(["a-b.png"]);
  expect(await problem).toBe("“film.mov” exceeds 25 MB. Choose a smaller file. “bad.txt” could not be attached. Try again.");
  expect(save).toHaveBeenCalledTimes(2);
  expect(discarded).toEqual([]);
  expect(await filesSettled("one")).toBe("");
});

test("files that no text takes are deleted again", async () => {
  const { discarded } = disk();
  await importFiles("gone", [file("a.png")], async () => "This idea was deleted, so nothing was attached.");
  await importFiles("gone", [file("b.png")], async () => { throw new Error("The draft could not be read"); });
  expect(discarded).toHaveLength(2);
});

test("a second paste waits for the first, and whoever asks waits for both", async () => {
  disk();
  const first = Promise.withResolvers<undefined>();
  const order: string[] = [];
  void importFiles("two", [file("first.png")], async () => { await first.promise; order.push("first"); return undefined; });
  void importFiles("two", [file("second.png")], async () => { order.push("second"); return undefined; });
  const settled = filesSettled("two").then(() => order.push("settled"));
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(order).toEqual([]);
  first.resolve(undefined);
  await settled;
  expect(order).toEqual(["first", "second", "settled"]);
});
