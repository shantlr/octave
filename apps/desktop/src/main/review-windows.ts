import { BrowserWindow } from "electron";
import { channels, type Command, type WorkspaceEvent } from "@octave/contracts";
import type { Launch } from "./launch.ts";
import { createWindow, focusWindow, isTrustedSender, pageAddress } from "./window.ts";

interface ReviewWindow {
  window: BrowserWindow;
  discussionId: string;
  address: string;
  isShown: boolean;
}

/** All that a review can ask for. It shows the content of files, so it gets nothing that it does not need. */
const allowed: ReadonlySet<Command["type"]> = new Set<Command["type"]>(["review.get", "review.choose", "review.files", "review.file", "review.check", "review.mark-viewed", "review.resize", "code-comment.save", "code-comment.remove", "window.ready"]);
/** Other events carry the conversation, which a review does not show. */
const forwarded: ReadonlySet<WorkspaceEvent["type"]> = new Set<WorkspaceEvent["type"]>(["repositories.changed", "code-comment.changed", "comments.removed", "discussion.changed", "project.changed"]);

/** In milliseconds. */
const closeTimeout = 1000;

/** One window for the review of each discussion. */
export class ReviewWindows {
  readonly #launch: Launch;
  readonly #open = new Map<string, ReviewWindow>();

  constructor(launch: Launch) {
    this.#launch = launch;
  }

  open(discussionId: string, commentId: string | null) {
    const existing = this.#open.get(discussionId);
    if (existing) {
      if (commentId !== null) existing.window.webContents.send(channels.showComment, commentId);
      if (existing.isShown) focusWindow(existing.window, this.#launch);
      return;
    }
    const address = pageAddress(this.#launch, "review.html", { discussion: discussionId, ...(commentId !== null && { comment: commentId }) });
    const window = createWindow(this.#launch, () => window.destroy(), { address, width: 1180, height: 820, minWidth: 480, minHeight: 400 });
    this.#open.set(discussionId, { window, discussionId, address, isShown: false });
    window.on("closed", () => {
      if (this.#open.get(discussionId)?.window === window) this.#open.delete(discussionId);
    });
    window.webContents.on("render-process-gone", () => setImmediate(() => window.destroy()));
    // The menu of Octave has no Close, because its main window has only itself to lose. This one can go at any time.
    window.webContents.on("before-input-event", (event, { type, key, meta, control, alt, shift }) => {
      const isClose = type === "keyDown" && key.toLowerCase() === "w" && !alt && !shift && (process.platform === "darwin" ? meta && !control : control && !meta);
      if (!isClose) return;
      event.preventDefault();
      window.close();
    });
  }

  senderOf(event: Electron.IpcMainInvokeEvent) {
    return [...this.#open.values()].find(({ window, address }) => isTrustedSender(event, window, address));
  }

  /** Only for its own discussion. */
  mayAsk({ discussionId }: ReviewWindow, command: Command) {
    if (!allowed.has(command.type)) return false;
    if ("discussionId" in command) return command.discussionId === discussionId;
    return command.type !== "code-comment.save" || command.comment.discussionId === discussionId;
  }

  /** Its first complete screen is drawn. */
  show(review: ReviewWindow) {
    if (!review.isShown) focusWindow(review.window, this.#launch);
    review.isShown = true;
  }

  send(event: WorkspaceEvent) {
    if (!forwarded.has(event.type)) return;
    for (const { window } of this.#open.values()) window.webContents.send(channels.workspaceEvent, event);
  }

  /** Before the core stops: a page saves its unfinished words while it closes. A page that hangs does not hold up the end. */
  async closeAll() {
    const closed = [...this.#open.values()].map(({ window }) => new Promise<void>((resolve) => {
      window.once("closed", resolve);
      window.close();
    }));
    await Promise.race([Promise.all(closed), new Promise((resolve) => setTimeout(resolve, closeTimeout))]);
  }

  coreStopped() {
    for (const { window } of this.#open.values()) window.webContents.send(channels.coreStopped);
  }
}
