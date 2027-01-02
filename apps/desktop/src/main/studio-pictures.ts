import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseOutline, screenSizes, type PictureResult, type WantedPicture } from "@octave/contracts";
import { BrowserWindow, session } from "electron";
import studioOutline from "virtual:studio-outline";

/** Each one is a process of its own for a moment. */
const maxAtOnce = 3;
/** A page that is stuck has to let the others go on. */
const patience = 10_000;
/** Of pictures on disk. Far more than anyone has open, and earlier versions are among them. */
const maxKept = 1500;
/** Its scripts never meet those of the page. */
const ownWorld = 871;
const partition = "octave-studio-pictures";

interface PicturesOptions {
  folder: string;
  /** Answers what a page asks for. The page has the same limits as in the preview. */
  respond: (url: string) => Promise<Response>;
  /** Where the page of a picture is. Undefined for one that is not a page any more. */
  addressOf: (wanted: WantedPicture) => Promise<string | undefined>;
  onFailed: () => void;
}

const nameOf = ({ revisionId, digest, device }: WantedPicture) => createHash("sha256").update(JSON.stringify([revisionId, digest, device, 1])).digest("hex");

/** Pictures of mockups. They are taken in hidden windows without any access to Octave, and stay on disk. */
export class StudioPictures {
  readonly #options: PicturesOptions;
  /** Also those that failed, so that a page that is stuck is tried once and not again and again. */
  readonly #known = new Map<string, Promise<PictureResult>>();
  readonly #failed = new Set<string>();
  readonly #waiting: (() => void)[] = [];
  readonly #windows = new Set<BrowserWindow>();
  #running = 0;
  #isReady = false;
  #isClosed = false;

  constructor(options: PicturesOptions) {
    this.#options = options;
  }

  get(wanted: WantedPicture): Promise<PictureResult> {
    const name = nameOf(wanted);
    if (wanted.isRetry && this.#failed.delete(name)) this.#known.delete(name);
    const known = this.#known.get(name);
    if (known) return known;
    const picture = this.#make(name, wanted).catch((): PictureResult => ({ status: "failed" }));
    this.#known.set(name, picture);
    void picture.then(({ status }) => status === "failed" && this.#failed.add(name));
    return picture;
  }

  /** The file behind an address of `get`. */
  async read(name: string) {
    return /^[a-f0-9]{64}$/.test(name) ? readFile(join(this.#options.folder, `${name}.jpg`)).catch(() => undefined) : undefined;
  }

  close() {
    this.#isClosed = true;
    for (const window of this.#windows) window.destroy();
  }

  async #make(name: string, wanted: WantedPicture): Promise<PictureResult> {
    const file = join(this.#options.folder, name);
    const ready = async (): Promise<PictureResult | undefined> => {
      const outline = await readFile(`${file}.json`, "utf8").then((text) => parseOutline(JSON.parse(text))).catch(() => undefined);
      const hasPicture = await stat(`${file}.jpg`).then(() => true, () => false);
      return outline && hasPicture ? { status: "ready", address: `octave-studio://picture/${name}`, outline } : undefined;
    };
    const saved = await ready();
    if (saved) {
      const now = new Date();
      await utimes(`${file}.jpg`, now, now).catch(() => {});
      return saved;
    }
    await this.#turn();
    try {
      const address = this.#isClosed ? undefined : await this.#options.addressOf(wanted);
      if (address === undefined) {
        // It has gone on to another version meanwhile, which has a picture of its own.
        this.#known.delete(name);
        return { status: "failed" };
      }
      const taken = await this.#take(address, screenSizes[wanted.device]);
      if (!taken) {
        this.#options.onFailed();
        return { status: "failed" };
      }
      await mkdir(this.#options.folder, { recursive: true, mode: 0o700 });
      // The outline comes last, and without it there is no picture.
      for (const [end, data] of [["jpg", taken.picture], ["json", JSON.stringify(taken.outline)]] as const) {
        await writeFile(`${file}.${end}.new`, data, { mode: 0o600 });
        await rename(`${file}.${end}.new`, `${file}.${end}`);
      }
      return { status: "ready", address: `octave-studio://picture/${name}`, outline: taken.outline };
    } finally {
      this.#running -= 1;
      this.#waiting.shift()?.();
    }
  }

  async #turn() {
    if (this.#running >= maxAtOnce) await new Promise<void>((resolve) => this.#waiting.push(resolve));
    this.#running += 1;
  }

  /** The session of these windows knows nothing of Octave, and reaches nothing but the page. */
  #prepare() {
    if (this.#isReady) return;
    this.#isReady = true;
    const own = session.fromPartition(partition);
    own.protocol.handle("octave-studio", ({ url }) => this.#options.respond(url));
    own.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    own.setPermissionCheckHandler(() => false);
    own.webRequest.onBeforeRequest(({ url }, callback) => callback({ cancel: !/^(?:octave-studio|data|blob):/.test(url) }));
    own.on("will-download", (event) => event.preventDefault());
    void this.#prune();
  }

  async #take(address: string, { width, height }: { width: number; height: number }) {
    this.#prepare();
    const window = new BrowserWindow({
      show: false,
      width,
      height,
      useContentSize: true,
      frame: false,
      enableLargerThanScreen: true,
      webPreferences: { partition, offscreen: { useSharedTexture: false, deviceScaleFactor: 2 }, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, disableDialogs: true },
    });
    this.#windows.add(window);
    const { webContents } = window;
    webContents.setAudioMuted(true);
    webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    webContents.on("will-navigate", (event) => event.preventDefault());
    webContents.on("will-frame-navigate", (event) => event.preventDefault());
    let timer: NodeJS.Timeout | undefined;
    const work = async () => {
      await window.loadURL(address);
      const outline = parseOutline(await webContents.executeJavaScriptInIsolatedWorld(ownWorld, [{ code: `(async () => { ${studioOutline}\nawait octaveStudioOutline.settle(); return octaveStudioOutline.collect(); })()` }]));
      const picture = await webContents.capturePage();
      return outline && !picture.isEmpty() ? { outline, picture: picture.toJPEG(88) } : undefined;
    };
    try {
      return await Promise.race([
        work().catch(() => undefined),
        new Promise<undefined>((resolve) => (timer = setTimeout(() => {
          // A script without an end would keep a processor busy after its window is gone.
          if (!window.isDestroyed()) webContents.forcefullyCrashRenderer();
          resolve(undefined);
        }, patience))),
      ]);
    } finally {
      clearTimeout(timer);
      this.#windows.delete(window);
      if (!window.isDestroyed()) window.destroy();
    }
  }

  async #prune() {
    const names = (await readdir(this.#options.folder).catch(() => [])).filter((name) => name.endsWith(".jpg"));
    if (names.length <= maxKept) return;
    const aged = await Promise.all(names.map(async (name) => ({ name, at: (await stat(join(this.#options.folder, name)).catch(() => undefined))?.mtimeMs ?? 0 })));
    for (const { name } of aged.sort((a, b) => b.at - a.at).slice(maxKept)) {
      const id = name.slice(0, -".jpg".length);
      await Promise.all(["jpg", "json"].map((end) => rm(join(this.#options.folder, `${id}.${end}`), { force: true })));
    }
  }
}
