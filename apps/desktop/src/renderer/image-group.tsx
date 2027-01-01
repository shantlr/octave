import type { SessionFile } from "@octave/contracts";
import { createContext, useState, type ReactNode } from "react";
import { ImageDialog } from "./image-dialog.tsx";
import { Download } from "./session-file.tsx";

export interface GroupImage {
  path: string;
  address: string;
  file: SessionFile;
}

interface Opened {
  images: GroupImage[];
  shown: GroupImage;
}

/** An agent can name one file by its whole path and by a part of it. A file that changed in between is another picture. */
function isSame(one: GroupImage, other: GroupImage) {
  const [short, long] = [one.path, other.path].map((path) => path.replace(/^\.\//, "")).sort((a, b) => a.length - b.length) as [string, string];
  return (short === long || long.endsWith(`/${short}`)) && one.address === other.address;
}

type Change = (update: (opened: Opened | undefined) => Opened | undefined) => void;

/** Which images are on the page, and which of them is open. */
class Members {
  readonly #images = new Map<Element, GroupImage>();
  readonly #change: Change;

  constructor(change: Change) {
    this.#change = change;
  }

  /** From now until the returned function is called. */
  join(element: Element, image: GroupImage) {
    this.#images.set(element, image);
    this.#refresh();
    return () => {
      this.#images.delete(element);
      this.#refresh();
    };
  }

  open(image: GroupImage) {
    this.#change(() => ({ images: this.#inOrder(), shown: image }));
  }

  #refresh() {
    this.#change((opened) => {
      if (!opened) return opened;
      const images = this.#inOrder();
      // Text that arrives can draw a picture again, which takes it away for a moment.
      return images.some((image) => isSame(image, opened.shown)) ? { ...opened, images } : opened;
    });
  }

  /** As on the page. They can load in any order. */
  #inOrder() {
    const all = [...this.#images].sort(([one], [other]) => (one.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)).map(([, image]) => image);
    return all.filter((image, index) => all.findIndex((other) => isSame(image, other)) === index);
  }
}

export const ImageMembers = createContext<Members | null>(null);

/** Around the images that one preview moves between, such as those of a turn. It owns the preview, which outlives a picture that is drawn again. */
export function ImageGroup({ children }: { children: ReactNode }) {
  const [opened, setOpened] = useState<Opened>();
  const [members] = useState(() => new Members(setOpened));
  return (
    <ImageMembers value={members}>
      {children}
      {opened && <GroupPreview {...opened} onShow={(shown) => setOpened({ ...opened, shown })} onClose={() => setOpened(undefined)} />}
    </ImageMembers>
  );
}

export const nameOf = (path: string) => path.split("/").at(-1)!;

function GroupPreview({ images, shown, onShow, onClose }: Opened & { onShow: (image: GroupImage) => void; onClose: () => void }) {
  return (
    <ImageDialog
      name={nameOf(shown.path)}
      address={shown.address}
      status=""
      strip={{
        label: "Images in this turn",
        images: images.map(({ path, address }) => ({ name: nameOf(path), thumbnail: address })),
        current: images.findIndex((image) => isSame(image, shown)),
        onShow: (index) => onShow(images[index]!),
      }}
      onClose={onClose}
    >
      <Download file={shown.file} />
    </ImageDialog>
  );
}
