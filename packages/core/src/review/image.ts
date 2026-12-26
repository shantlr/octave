/** The kinds of pictures that Chromium shows, by how their content starts. A name can say anything. */
export function imageTypeOf(bytes: Buffer) {
  const starts = (text: string, at = 0) => bytes.subarray(at, at + text.length).toString("latin1") === text;
  if (starts("\x89PNG\r\n\x1a\n")) return "image/png";
  if (starts("\xff\xd8\xff")) return "image/jpeg";
  if (starts("GIF87a") || starts("GIF89a")) return "image/gif";
  if (starts("RIFF") && starts("WEBP", 8)) return "image/webp";
  if (starts("ftypavif", 4) || starts("ftypavis", 4)) return "image/avif";
  if (starts("\0\0\x01\0")) return "image/x-icon";
  if (starts("BM") && starts("\0\0\0\0", 6)) return "image/bmp";
  return undefined;
}
