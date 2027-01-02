import { createHash } from "node:crypto";
import { mkdtempSync, renameSync, rmSync, writeFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parse, serialize, type DefaultTreeAdapterMap } from "parse5";
import { maxDesignTitleLength, maxExportLength, parseAbout, parseFlows, parseMap, parseTweaks, type FlowStep, type PlannedScreen, type ScreenAbout, type StudioMap, type TweakPart } from "@octave/contracts";

export function brainstormPath(projects: string, project: string, discussion: string) {
  const parts = [basename(projects), project, "discussions", discussion, "workspace"];
  if (parts.some(part => !/^[\w-]+$/.test(part))) return undefined;
  return parts;
}

export function openBrainstorm(projects: string, project: string, discussion: string) {
  let path = realpathSync(dirname(projects));
  const parts = brainstormPath(projects, project, discussion);
  if (!parts) throw new Error("Invalid workspace component");
  for (const part of parts) {
    path = join(path, part);
    mkdirSync(path, { recursive: true, mode: 0o700 });
    if (!lstatSync(path).isDirectory()) throw new Error("Unexpected link in workspace");
  }
  const temp = join(path, ".tmp");
  mkdirSync(temp, { recursive: true, mode: 0o700 });
  if (!lstatSync(temp).isDirectory()) throw new Error("Unexpected link in workspace");
  return path;
}

export interface StudioPage {
  path: string;
  title: string;
  parent?: string;
  flows?: FlowStep[];
  about?: ScreenAbout;
  tweaks?: TweakPart[];
  html: string;
  digest: string;
}

// Resolve from a bounded inventory of ordinary files. No arbitrary file reads from HTML.
function inventory(workspace: string) {
  const root = join(workspace, "studio");
  const files = new Set<string>();
  let remaining = 2048;
  function walk(dir: string, depth: number) {
    if (depth > 10 || !lstatSync(dir).isDirectory()) throw new Error("Incomplete Studio inventory");
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      if (--remaining < 0) throw new Error("Studio inventory limit");
      if (item.name.startsWith(".") || item.name === "node_modules") continue;
      const path = join(dir, item.name);
      if (item.isDirectory()) walk(path, depth + 1);
      else if (item.isFile()) files.add(path);
    }
  }
  if (lstatSync(root, { throwIfNoEntry: false })) walk(root, 0);
  let budget = 32_000_000;
  function read(path: string) {
    if (!files.has(path) || realpathSync(path) !== path) throw new Error("Missing Studio file");
    const info = lstatSync(path);
    if (!info.isFile() || info.nlink !== 1 || info.size > maxExportLength || (budget -= info.size) < 0) throw new Error("Invalid Studio file");
    return readFileSync(path);
  }

  return { root, files, read };
}

export function scanStudio(workspace: string) {
  const { root, files, read } = inventory(workspace);
  const pages: StudioPage[] = [];
  /** By screen: what its newest files say about it, although its page cannot be shown. */
  const missing = new Map<string, PlannedScreen>();
  const present = new Set<string>();
  const invalid = new Set<string>();
  const unusable: string[] = [];
  for (const file of [...files].sort((a, b) => a.localeCompare(b, "en", { numeric: true }))) {
    if (basename(file) !== "design.json" && basename(file) !== "index.html") continue;
    const dir = dirname(file);
    const path = relative(root, dir);
    present.add(path);
    if (!/^[\w-]+(?:\/[\w-]+)*$/.test(path) || basename(file) !== "design.json") continue;
    try {
      const metadata = JSON.parse(read(file).toString());
      const { title, parent, tweaks } = metadata;
      if (typeof title !== "string" || !title.trim() || title.length > maxDesignTitleLength || (parent !== undefined && typeof parent !== "string")) continue;
      const flows = parseFlows(metadata.flows);
      const about = parseAbout(metadata);
      const html = bundleIfComplete(dir);
      if (html === undefined) {
        const [id] = path.split("/") as [string];
        // An alternative belongs to the screen of its parent, which is on the map already.
        if (parent === undefined || parent.split("/")[0] === id) missing.set(id, { id, title: about?.screen ?? title.trim(), flows: flows ?? [], ...(about?.purpose && { purpose: about.purpose }), ...(about?.device && { device: about.device }), ...(about?.role && { role: about.role }), ...(about?.review?.question && { question: about.review.question }), missing: path });
        continue;
      }
      const parts = parseTweaks(tweaks);
      // The page still shows, so the notice has to say what is missing.
      if (!parts) unusable.push(`${path} (tweaks)`);
      pages.push({ ...(parts?.length && { tweaks: parts }), ...(flows && { flows }), ...(about && { about }), path, title: title.trim(), parent, html, digest: createHash("sha256").update(html).digest("hex") });
    } catch {
      // Editors can replace a set of files in any order. Keep the last working preview until complete.
    }
  }
  for (const path of present) invalid.add(path);
  for (const page of pages) invalid.delete(page.path);
  for (const path of unusable) invalid.add(path);
  return { pages, present, invalid, missing: [...missing.values()], map: readMap() };

  function bundleIfComplete(dir: string) {
    try {
      const html = bundle(dir, read);
      return html.length > maxExportLength ? undefined : html;
    } catch {
      return undefined;
    }
  }

  /** `null` when there is none. Undefined while it cannot be read, so that the last one stays. */
  function readMap(): StudioMap | null | undefined {
    const file = join(root, "map.json");
    if (!files.has(file)) return null;
    try {
      const map = parseMap(JSON.parse(read(file).toString()));
      if (map) return map;
    } catch {
      // An agent may still be writing it.
    }
    invalid.add("map.json");
    return undefined;
  }
}

function readImage(path: string, read: (path: string) => Buffer<ArrayBuffer>) {
  const ext = /\.(png|jpe?g|gif|webp|avif|svg)$/i.exec(path)?.[1]?.toLowerCase();
  if (!ext) throw new Error("Unsupported image");
  const type = ext === "svg" ? "svg+xml" : ext === "jpg" ? "jpeg" : ext;
  const data = read(path);
  return { type, data };
}

/** One bounded inventory and budget for the lifetime of an interactive page. */
export function studioImages(workspace: string, htmlLength: number) {
  const { root, read } = inventory(workspace);
  const loaded = new Map<string, ReturnType<typeof readImage>>();
  let left = maxExportLength - htmlLength;
  return (name: string) => {
    const path = resolve(root, decodeURIComponent(name));
    const existing = loaded.get(path);
    if (existing) return existing;
    const image = readImage(path, read);
    // Charge the same base64 space as an image embedded in the page.
    const size = 4 * Math.ceil(image.data.length / 3) + `data:image/${image.type};base64,`.length;
    if (size > left) throw new Error("Oversize preview");
    left -= size;
    loaded.set(path, image);
    return image;
  };
}

function bundle(dir: string, read: (path: string) => Buffer<ArrayBuffer>) {
  const page = parse(read(join(dir, "index.html")).toString());
  let left = maxExportLength;
  const local = (base: string, ref: string) => {
    if (/^(?:[\w+-]+:|\/)/.test(ref)) throw new Error("Expected a relative file");
    return resolve(base, decodeURIComponent(ref.split(/[?#]/)[0]!));
  };
  const image = (base: string, ref: string) => {
    if (/^(?:data:|#)/i.test(ref)) return ref;
    const path = local(base, ref);
    const { type, data } = readImage(path, read);
    if ((left -= data.length) < 0) throw new Error("Oversize preview");
    return `data:image/${type};base64,${data.toString("base64")}`;
  };
  const css = (base: string, text: string) => text.replace(/url\(\s*["']?([^"')]+?)["']?\s*\)/gi, (_, ref) => `url("${image(base, ref)}")`);
  function visit(node: DefaultTreeAdapterMap["node"]) {
    if ("tagName" in node) {
      const attr = (name: string) => node.attrs.find((a) => a.name === name);
      const src = attr("src");
      const href = attr("href");
      const style = attr("style");
      if (style) style.value = css(dir, style.value);
      if (node.tagName === "img" && src) src.value = image(dir, src.value);
      if (node.tagName === "script" && src) {
        const path = local(dir, src.value);
        if (!path.endsWith(".js")) throw new Error("Expected a JS file");
        src.value = "data:text/javascript;base64," + read(path).toString("base64");
      }
      if (node.tagName === "style") {
        for (const child of node.childNodes) if ("value" in child) child.value = css(dir, child.value);
      }
      if (node.tagName === "link" && attr("rel")?.value === "stylesheet" && href) {
        const path = local(dir, href.value);
        if (!path.endsWith(".css")) throw new Error("Expected a CSS file");
        node.nodeName = node.tagName = "style";
        node.attrs = [];
        node.childNodes = [{ nodeName: "#text", value: css(dirname(path), read(path).toString()).replace(/<\/style/gi, "<\\/style"), parentNode: node }];
      }
    }
    if ("childNodes" in node) for (const child of node.childNodes) visit(child);
  }
  visit(page);
  return serialize(page);
}

/** Stage a new direction next to the original. Shared Studio assets keep their relative URLs. */
export function branchStudio(workspace: string, source: string, requestId: string) {
  const { root, files, read } = inventory(workspace);
  const dir = join(root, source);
  // Whoever branches a screen wants to change it.
  const { role: _role, ...metadata } = JSON.parse(read(join(dir, "design.json")).toString());
  const name = "branch-" + createHash("sha256").update(requestId).digest("hex").slice(0, 16);
  const parts = source.split("/");
  const original = join(root, parts[0]!);
  const suffix = parts.slice(1);
  if (suffix.length && /^v\d+$/.test(suffix.at(-1)!)) suffix[suffix.length - 1] = "v1";
  const path = [name, ...suffix].join("/");
  const destination = join(root, name);
  if (lstatSync(destination, { throwIfNoEntry: false })) {
    const existing = JSON.parse(read(join(root, path, "design.json")).toString());
    if (existing.parent !== source) throw new Error("Branch already exists");
    return path;
  }
  const stage = mkdtempSync(join(root, ".branch-"));
  try {
    const target = join(stage, ...suffix);
    const copy = (file: string) => {
      const data = read(file);
      if (file.startsWith(original + "/")) {
        const to = file.startsWith(dir + "/") ? join(target, relative(dir, file)) : join(stage, relative(original, file));
        mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
        writeFileSync(to, data, { mode: 0o600 });
      }
      return data;
    };
    bundle(dir, copy);
    for (const file of files) {
      if (file.startsWith(dir + "/") && !file.endsWith("/design.json")) copy(file);
    }
    writeFileSync(join(target, "design.json"), JSON.stringify({ ...metadata, parent: source }, null, 2), { mode: 0o600 });
    renameSync(stage, destination);
    return path;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
