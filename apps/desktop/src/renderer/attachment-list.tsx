import type { Attachment } from "@octave/contracts";
import { Files } from "./file-preview.tsx";
import { Download } from "./session-file.tsx";
import { useContext, useEffect, useState } from "react";
import { Icon } from "./controls.tsx";
import { ImageDialog, type Strip } from "./image-dialog.tsx";
import { addressOf } from "./review/image-view.tsx";
import "./attachment-list.css";

const isImageName = /\.(?:a?png|jpe?g|jpe|jfif|pjp|pjpeg|gif|webp|avif|ico|bmp|svg)$/i;

async function load({ id, name }: Attachment) {
  const address = addressOf(await window.octave.loadAttachment(id, name), name);
  if (address === undefined) throw new Error("Not a picture");
  return address;
}

/** Twice the size on the screen, for sharp displays. */
const size = 112;
const thumbnails = new Map<string, string>();
let queue: Promise<unknown> = Promise.resolve();

/** A small copy, so large photos do not stay in memory. One after the other, because a long discussion can have many. */
function thumbnailOf(file: Attachment) {
  const next = queue.then(async () => {
    const known = thumbnails.get(file.id);
    if (known !== undefined) return known;
    const image = new Image();
    image.src = await load(file);
    await image.decode();
    // An SVG does not need to have a size.
    const width = image.naturalWidth || size;
    const height = image.naturalHeight || size;
    const scale = size / Math.min(width, height);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    canvas.getContext("2d")!.drawImage(image, (size - width * scale) / 2, (size - height * scale) / 2, width * scale, height * scale);
    const thumbnail = canvas.toDataURL();
    thumbnails.set(file.id, thumbnail);
    return thumbnail;
  });
  queue = next.catch(() => {});
  return next;
}

/** The thumbnail of a stored image, drawn when it is first on screen. `null` when the file holds no image. */
export function useThumbnail(file: Attachment) {
  const [drawn, setDrawn] = useState<string | null | undefined>(() => (isImageName.test(file.name) ? thumbnails.get(file.id) : null));
  useEffect(() => {
    if (drawn !== undefined) return;
    let current = true;
    thumbnailOf(file).then(
      (address) => { if (current) setDrawn(address); },
      () => { if (current) setDrawn(null); },
    );
    return () => { current = false; };
    // The same id always stands for the same stored file.
  }, [file.id]);
  return drawn;
}

/** Its file is on the way out. */
export const forgetThumbnail = (id: string) => void thumbnails.delete(id);

/** Only one time each. Pasted lines can name a file twice. */
const withoutRepeats = (files: Attachment[]) => files.filter(({ id }, index) => files.findIndex((file) => file.id === id) === index);

/** Images as thumbnails, and other files as chips in a row below. Without `onRemove`, they were sent already. */
export function AttachmentList({ files, disabled = false, onRemove }: { files: Attachment[]; disabled?: boolean; onRemove?: (index: number) => void }) {
  // A name can promise an image that the file does not hold. Those have `null` here, and move to the other files.
  const [drawn, setDrawn] = useState<ReadonlyMap<string, string | null>>(new Map());
  const thumbnailFor = (id: string) => drawn.get(id) ?? thumbnails.get(id);
  // Their thumbnail is still there, and the file behind it is not.
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set());
  const [shownId, setShownId] = useState<string>();
  const isImageFile = ({ id, name }: Attachment) => isImageName.test(name) && drawn.get(id) !== null;
  const shown = files.find((file) => file.id === shownId && isImageFile(file));
  useEffect(() => { if (!shown) setShownId(undefined); }, [shown]);
  if (files.length === 0) return null;
  const items = files.map((file, index) => ({
    file,
    disabled,
    // Not the index alone, so the others stay as they are when one leaves. Pasted lines can name a file twice.
    key: `${file.id}-${files.slice(0, index).filter(({ id }) => id === file.id).length}`,
    onRemove: onRemove && (() => onRemove(index)),
  }));
  const images = items.filter(({ file }) => isImageFile(file));
  const others = items.filter(({ file }) => !isImageFile(file));
  const strip = shown && withoutRepeats(files).filter((file) => file === shown || (isImageFile(file) && thumbnailFor(file.id) !== undefined && !missing.has(file.id)));
  return (
    <div className="attachment-list">
      {images.length > 0 && (
        <div className="images" role="group" aria-label="Images">
          {images.map(({ key, ...item }) => <AttachedImage key={key} {...item} thumbnail={thumbnailFor(item.file.id)} onDrawn={(thumbnail) => setDrawn((current) => new Map(current).set(item.file.id, thumbnail))} onOpen={() => setShownId(item.file.id)} />)}
        </div>
      )}
      {others.length > 0 && (
        <div className="files" role="group" aria-label="Files">
          {others.map(({ key, ...item }) => <AttachedFile key={key} {...item} />)}
        </div>
      )}
      {shown && strip && (
        <AttachmentPreview
          file={shown}
          strip={{
            label: "Images in this message",
            images: strip.map(({ id, name }) => ({ name, thumbnail: thumbnailFor(id) })),
            current: strip.indexOf(shown),
            onShow: (index) => setShownId(strip[index]!.id),
          }}
          onMissing={(isMissing) => setMissing((current) => {
            const next = new Set(current);
            if (isMissing) next.add(shown.id);
            else next.delete(shown.id);
            return next;
          })}
          onClose={() => setShownId(undefined)}
        />
      )}
    </div>
  );
}

interface ItemProps {
  file: Attachment;
  disabled: boolean;
  onRemove: (() => void) | undefined;
}

function AttachedFile({ file: { id, name }, disabled, onRemove }: ItemProps) {
  const open = useContext(Files)?.open;
  if (!onRemove && open) return <button type="button" className="attachment-file" title={name} onClick={() => open(name, { entryId: undefined, attachmentId: id })}><Icon name="file" small /><span>{name}</span></button>;
  if (!onRemove) return <span className="attachment-file" title={name}><Icon name="file" small /><span>{name}</span></span>;
  const remove = `Remove ${name}`;
  return <button type="button" className="outline" aria-label={remove} title={remove} disabled={disabled} onClick={onRemove}><span>{name}</span><Icon name="close" small /></button>;
}

interface ImageProps extends ItemProps {
  thumbnail: string | undefined;
  onDrawn: (thumbnail: string | null) => void;
  onOpen: () => void;
}

function AttachedImage({ file, disabled, onRemove, thumbnail, onDrawn, onOpen }: ImageProps) {
  const { id, name } = file;
  useEffect(() => {
    if (thumbnail !== undefined) return;
    let current = true;
    thumbnailOf(file).then(
      (address) => { if (current) onDrawn(address); },
      () => { if (current) onDrawn(null); },
    );
    return () => { current = false; };
    // The same id always stands for the same stored file.
  }, [id]);

  const remove = `Remove ${name}`;
  return (
    <div className="attachment-image">
      <button type="button" className="open" aria-label={`Preview ${name}`} title={name} aria-haspopup="dialog" onClick={onOpen}>
        {thumbnail !== undefined && <img src={thumbnail} alt="" draggable={false} />}
      </button>
      {onRemove && <button type="button" className="remove" aria-label={remove} title={remove} disabled={disabled} onClick={onRemove}><Icon name="close" small /></button>}
    </div>
  );
}

interface PreviewProps {
  file: Attachment;
  strip: Strip;
  /** Whether the file could be read this time. */
  onMissing: (isMissing: boolean) => void;
  onClose: () => void;
}

function AttachmentPreview({ file, strip, onMissing, onClose }: PreviewProps) {
  const [loaded, setLoaded] = useState<{ id: string; address: string | undefined }>();
  // The last image is not this one.
  const result = loaded?.id === file.id ? loaded : undefined;
  useEffect(() => {
    let current = true;
    load(file).then(
      (address) => {
        if (!current) return;
        setLoaded({ id: file.id, address });
        onMissing(false);
      },
      () => {
        if (!current) return;
        setLoaded({ id: file.id, address: undefined });
        onMissing(true);
      },
    );
    return () => { current = false; };
  }, [file.id]);
  const files = useContext(Files);
  return <ImageDialog name={file.name} address={result?.address} status={result && result.address === undefined ? "This image could not be loaded." : ""} strip={strip} onClose={onClose}>
    {files && <Download file={{ type: "attachment.load", attachmentId: file.id, name: file.name }} />}
  </ImageDialog>;
}
