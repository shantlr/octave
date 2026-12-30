import type { Attachment } from "@octave/contracts";
import { Files } from "./file-preview.tsx";
import { Download } from "./session-file.tsx";
import { useContext, useEffect, useState } from "react";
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

/** Images as thumbnails, and other files as chips in a row below. Without `onRemove`, they were sent already. */
export function AttachmentList({ files, disabled = false, onRemove }: { files: Attachment[]; disabled?: boolean; onRemove?: (index: number) => void }) {
  // A name can promise an image that the file does not hold. Those move to the other files.
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());
  if (files.length === 0) return null;
  const items = files.map((file, index) => ({
    file,
    disabled,
    // Not the index alone, so the others stay as they are when one leaves. Pasted lines can name a file twice.
    key: `${file.id}-${files.slice(0, index).filter(({ id }) => id === file.id).length}`,
    onRemove: onRemove && (() => onRemove(index)),
  }));
  const isImage = ({ file }: { file: Attachment }) => isImageName.test(file.name) && !broken.has(file.id);
  const images = items.filter(isImage);
  const others = items.filter((item) => !isImage(item));
  return (
    <div className="attachment-list">
      {images.length > 0 && (
        <div className="images" role="group" aria-label="Images">
          {images.map(({ key, ...item }) => <AttachedImage key={key} {...item} onBroken={() => setBroken((current) => new Set(current).add(item.file.id))} />)}
        </div>
      )}
      {others.length > 0 && (
        <div className="files" role="group" aria-label="Files">
          {others.map(({ key, ...item }) => <AttachedFile key={key} {...item} />)}
        </div>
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
  const files = useContext(Files);
  if (!onRemove && files) return <button type="button" className="attachment-file" title={name} onClick={() => files.open(name, { entryId: undefined, attachmentId: id })}><Icon name="file" small /><span>{name}</span></button>;
  if (!onRemove) return <span className="attachment-file" title={name}><Icon name="file" small /><span>{name}</span></span>;
  const remove = `Remove ${name}`;
  return <button type="button" className="outline" aria-label={remove} title={remove} disabled={disabled} onClick={onRemove}><span>{name}</span><Icon name="close" small /></button>;
}

function AttachedImage({ file, disabled, onRemove, onBroken }: ItemProps & { onBroken: () => void }) {
  const { id, name } = file;
  const [thumbnail, setThumbnail] = useState(() => thumbnails.get(id));
  const [isOpen, setIsOpen] = useState(false);
  useEffect(() => {
    if (thumbnail !== undefined) return;
    let current = true;
    thumbnailOf(file).then(
      (address) => { if (current) setThumbnail(address); },
      () => { if (current) onBroken(); },
    );
    return () => { current = false; };
    // The same id always stands for the same stored file.
  }, [id]);

  const remove = `Remove ${name}`;
  return (
    <div className="attachment-image">
      <button type="button" className="open" aria-label={`Preview ${name}`} title={name} aria-haspopup="dialog" onClick={() => setIsOpen(true)}>
        {thumbnail !== undefined && <img src={thumbnail} alt="" draggable={false} />}
      </button>
      {onRemove && <button type="button" className="remove" aria-label={remove} title={remove} disabled={disabled} onClick={onRemove}><Icon name="close" small /></button>}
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
  const files = useContext(Files);
  return <ImageDialog name={file.name} address={address} status={status} onClose={onClose}>
    {files && <Download file={{ type: "attachment.load", attachmentId: file.id, name: file.name }} />}
  </ImageDialog>;
}
