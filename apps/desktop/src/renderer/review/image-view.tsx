import type { FileContent, ReviewFile, ReviewView } from "@octave/contracts";
import { useState } from "react";
import { sideNames } from "./review-text.ts";
import { describeSize } from "./review-text.ts";

/** As an address that needs no file and no network. A picture in an `img` runs no script and loads nothing, also when it is an SVG. */
export function addressOf(content: FileContent, path: string) {
  if (content.type === "image") return `data:${content.mediaType};base64,${content.data}`;
  // Its text is compared below as well.
  if (content.type === "text" && content.text !== "" && /\.svg$/i.test(path)) return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(content.text)}`;
  return undefined;
}

/** The pictures of a file above its lines: one below the other, side by side, or only the current one. */
export function ImagePreview({ file, view }: { file: ReviewFile; view: ReviewView }) {
  const sides = (view === "current" ? (["current"] as const) : (["original", "current"] as const)).flatMap((side) => {
    const content = file[side];
    const address = addressOf(content, side === "original" ? (file.oldPath ?? file.path) : file.path);
    return address === undefined ? [] : [{ side, address, bytes: content.type === "image" ? content.bytes : undefined }];
  });
  if (sides.length === 0) return null;
  return (
    <div className={`pictures ${view}`}>
      {sides.map(({ side, address, bytes }) => (
        <Picture key={side} name={sideNames[side]} address={address} bytes={bytes} />
      ))}
    </div>
  );
}

function Picture({ name, address, bytes }: { name: string; address: string; bytes: number | undefined }) {
  const [seen, setSeen] = useState<{ address: string; size: string | undefined }>();
  // The last picture stays until the next one is there.
  const isBroken = seen?.address === address && seen.size === undefined;
  return (
    <figure>
      <figcaption>
        <b>{name}</b> {[seen?.size, bytes !== undefined && describeSize(bytes)].filter(Boolean).join(" · ")}
      </figcaption>
      <div className="canvas">
        {isBroken ? (
          <p>This picture is damaged, or of a kind that cannot be shown.</p>
        ) : (
          <img
            className={seen ? "seen" : ""}
            src={address}
            alt={`${name} picture`}
            draggable={false}
            onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => setSeen({ address, size: `${naturalWidth} × ${naturalHeight} px` })}
            onError={() => setSeen({ address, size: undefined })}
          />
        )}
      </div>
    </figure>
  );
}
