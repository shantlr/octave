import { watch } from "node:fs";
import { scanStudio } from "./workspace.ts";

export type WorkspacePart = "brief" | "studio";
export type StudioScan = ReturnType<typeof scanStudio>;
/** `scan` reads the Studio once, however many runs work in the folder. */
export type WorkspaceLook = (parts: ReadonlySet<WorkspacePart>, scan: () => StudioScan) => void;

const both: readonly WorkspacePart[] = ["brief", "studio"];
/** An agent writes several files one right after the other. */
const pause = 300;
/** macOS starts the watcher a moment later and does not tell what was written until then, so one look follows in any case. */
const startTime = 1000;
/** After the system gave up on a folder. */
const retryPause = 5000;

interface Folder {
  watcher: { close: () => void } | undefined;
  looks: Set<WorkspaceLook>;
  changed: Set<WorkspacePart>;
  timer: NodeJS.Timeout | undefined;
  retry: NodeJS.Timeout | undefined;
}

/** What belongs to neither part says nothing. The system does not always name what changed, and then it can be anything. */
export function partsOf(name: string | null): readonly WorkspacePart[] {
  if (!name) return both;
  const [top] = name.split(/[\\/]/, 1);
  return top === "studio" ? ["studio"] : top === "brief" ? ["brief"] : [];
}

/** Follows the folders in which agents write. A discussion and its threads share one, so they also share its watcher. */
export class WorkspaceWatch {
  readonly #folders = new Map<string, Folder>();
  readonly #watch: typeof watch;

  constructor(watchFolder: typeof watch = watch) {
    this.#watch = watchFolder;
  }

  /** Calls `look` with the parts that may have changed, until the returned function is called. */
  follow(path: string, look: WorkspaceLook) {
    let folder = this.#folders.get(path);
    if (!folder) {
      folder = { watcher: undefined, looks: new Set(), changed: new Set(), timer: undefined, retry: undefined };
      this.#folders.set(path, folder);
      this.#attach(path, folder);
    }
    folder.looks.add(look);
    const first = setTimeout(() => look(new Set(both), () => scanStudio(path)), startTime);
    return () => {
      clearTimeout(first);
      folder.looks.delete(look);
      if (folder.looks.size > 0 || this.#folders.get(path) !== folder) return;
      this.#folders.delete(path);
      folder.watcher?.close();
      clearTimeout(folder.timer);
      clearTimeout(folder.retry);
    };
  }

  #attach(path: string, folder: Folder) {
    const isOpen = () => this.#folders.get(path) === folder;
    const again = () => {
      folder.watcher?.close();
      folder.watcher = undefined;
      clearTimeout(folder.retry);
      folder.retry = setTimeout(() => {
        this.#attach(path, folder);
        // Nobody told what happened in between.
        this.#note(path, folder, both);
      }, retryPause);
    };
    try {
      const watcher = this.#watch(path, { recursive: true }, (_, name) => isOpen() && this.#note(path, folder, partsOf(name)));
      folder.watcher = watcher;
      watcher.on("error", () => isOpen() && folder.watcher === watcher && again());
    } catch {
      again();
    }
  }

  #note(path: string, folder: Folder, parts: readonly WorkspacePart[]) {
    if (parts.length === 0) return;
    for (const part of parts) folder.changed.add(part);
    clearTimeout(folder.timer);
    folder.timer = setTimeout(() => {
      const changed = folder.changed;
      folder.changed = new Set();
      let found: StudioScan | undefined;
      for (const look of [...folder.looks]) look(changed, () => (found ??= scanStudio(path)));
    }, pause);
  }
}
