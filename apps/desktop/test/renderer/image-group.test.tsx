// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { FileLink, Files } from "../../src/renderer/file-preview.tsx";
import { ImageGroup } from "../../src/renderer/image-group.tsx";

afterEach(() => vi.unstubAllGlobals());

const png = (data: string) => ({ type: "image", mediaType: "image/png", data, bytes: data.length });

test("one file under several paths appears once, other files with its content or its name stay, and all stand as in the reply", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  HTMLDialogElement.prototype.showModal = HTMLDialogElement.prototype.close = () => {};
  Element.prototype.scrollIntoView = () => {};
  const files: Record<string, string> = { "out/a.png": "AAAA", "/work/out/a.png": "AAAA", "./out/a.png": "AAAA", "old/a.png": "BBBB", "copy.png": "AAAA" };
  vi.stubGlobal("octave", { review: { preview: async (_discussion: string, path: string) => png(files[path]!) } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(
    <Files value={{ discussionId: "discussion" }}>
      <ImageGroup>{Object.keys(files).map((path) => <FileLink key={path} target={path}>{path}</FileLink>)}</ImageGroup>
    </Files>,
  ));
  const pictures = [...host.querySelectorAll("img")];
  expect(pictures).toHaveLength(5);
  // The last one is read first.
  for (const picture of pictures.toReversed()) await act(async () => void picture.dispatchEvent(new Event("load")));

  await act(async () => pictures[1]!.closest("button")!.click());
  const thumbnails = () => [...document.querySelectorAll<HTMLElement>(".filmstrip button")];
  expect(thumbnails().map(({ title }) => title)).toEqual(["a.png", "a.png", "copy.png"]);
  expect(thumbnails().map((button) => button.getAttribute("aria-current"))).toEqual(["true", "false", "false"]);
  await act(async () => thumbnails()[1]!.click());
  expect(document.querySelector(".picture img")!.getAttribute("src")).toContain("BBBB");
  await act(async () => root.unmount());
  host.remove();
});
