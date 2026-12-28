import type { Attachment } from "@octave/contracts";
import { useEffect, useState } from "react";
import { Icon } from "./controls.tsx";
import { ImageDialog } from "./image-dialog.tsx";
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

/** Images as thumbnails, other files as chips. Without `onRemove`, they were sent already. */
export function AttachmentList({ files, disabled = false, onRemove }: { files: Attachment[]; disabled?: boolean; onRemove?: (index: number) => void }) {
  if (files.length === 0) return null;
  return (
    <div className="attachment-list">
      {files.map((file, index) => (
        // Not the index alone, so the others stay as they are when one leaves. Pasted lines can name a file twice.
        <AttachmentItem key={`${file.id}-${files.slice(0, index).filter(({ id }) => id === file.id).length}`} file={file} disabled={disabled} onRemove={onRemove && (() => onRemove(index))} />
      ))}
    </div>
  );
}

function AttachmentItem({ file, disabled, onRemove }: { file: Attachment; disabled: boolean; onRemove: (() => void) | undefined }) {
  const { id, name } = file;
  const [thumbnail, setThumbnail] = useState(() => thumbnails.get(id));
  // The name can promise an image that the file does not hold.
  const [isImage, setIsImage] = useState(() => isImageName.test(name));
  const [isOpen, setIsOpen] = useState(false);
  useEffect(() => {
    if (!isImage || thumbnail !== undefined) return;
    let current = true;
    thumbnailOf(file).then(
      (address) => { if (current) setThumbnail(address); },
      () => { if (current) setIsImage(false); },
    );
    return () => { current = false; };
    // The same id always stands for the same stored file.
  }, [id]);

  const remove = `Remove ${name}`;
  if (!isImage) {
    if (!onRemove) return <span className="attachment-file" title={name}><Icon name="file" /><span>{name}</span></span>;
    return <button type="button" className="outline" aria-label={remove} title={remove} disabled={disabled} onClick={onRemove}><span>{name}</span><Icon name="close" /></button>;
  }
  return (
    <div className="attachment-image">
      <button type="button" className="open" aria-label={`Preview ${name}`} title={name} aria-haspopup="dialog" onClick={() => setIsOpen(true)}>
        {thumbnail !== undefined && <img src={thumbnail} alt="" draggable={false} />}
      </button>
      {onRemove && <button type="button" className="remove" aria-label={remove} title={remove} disabled={disabled} onClick={onRemove}><Icon name="close" /></button>}
      {isOpen && <AttachmentPreview file={file} onClose={() => setIsOpen(false)} />}
    </div>
  );
}

function AttachmentPreview({ file, onClose }: { file: Attachment; onClose: () => void }) {
  const [address, setAddress] = useState<string>();
  const [status, setStatus] = useState("Loading image…");
  useEffect(() => {
    let current = true;
    load(file).then(
      (loaded) => {
        if (!current) return;
        setAddress(loaded);
        setStatus("");
      },
      () => { if (current) setStatus("This image could not be loaded."); },
    );
    return () => { current = false; };
  }, [file.id]);
  return <ImageDialog name={file.name} address={address} status={status} onClose={onClose} />;
}
