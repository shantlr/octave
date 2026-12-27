import { randomUUID } from "node:crypto";
import { userInfo } from "node:os";
import { basename } from "node:path";
import type { TerminalEvent, TerminalExit, TerminalSize, OpenTerminalResult } from "@octave/contracts/terminal";
import { drawScreen, splitOpenSequence } from "./screen.ts";
import { SerializeAddon } from "./serialize-addon.js";
import headless from "@xterm/headless";
import type { IPty } from "node-pty";
import { shellEnvironment } from "./environment.ts";
import { activityOf, endProcesses, listProcesses, markVariable, stillRunning, type ProcessRow, type TerminalActivity } from "./process-tree.ts";
import { loadPty } from "./pty.ts";
import { folderIdentity, isCheckoutOf, type ResolveImplementationWorkspace, type WorktreeBinding } from "./workspace.ts";

export interface ImplementationKey {
  repositoryId: string;
  implementationId: string;
}

/** Only fixed words and numbers. Nothing that a shell prints or a person types. */
export interface TerminalRecord {
  operation: "terminal.start" | "terminal.stop" | "terminal.end" | "open-in";
  outcome: "done" | "refused" | "failed";
  reason?: string;
}

export interface TerminalUse extends ImplementationKey, TerminalActivity {}

export interface TerminalsOptions {
  resolve: ResolveImplementationWorkspace;
  record?: (event: TerminalRecord) => void;
  /** The login shell of the person. Tests choose one without personal settings. */
  shell?: { file: string; args: string[] };
  env?: NodeJS.ProcessEnv;
}

/** Whoever shows a terminal. `owner` is the page, because one that is gone cannot hide its views. */
export interface TerminalViewer {
  owner: unknown;
  send: (event: TerminalEvent) => void;
}

interface View extends TerminalViewer {
  id: string;
  discussionId: string;
  /** Sent, but not drawn yet. In characters. */
  waiting: number;
  /** What arrives before the first screen is ready. */
  early: string[] | undefined;
  /** The window is minimized or covered. Its page draws very slowly then, and a program would have to wait for it. */
  isAsleep: boolean;
  hasMissed: boolean;
}

interface Opening {
  owner: unknown;
  isGone: boolean;
  /** What is typed while the checkout is still being checked. */
  typed: string;
}

interface Session {
  key: ImplementationKey;
  binding: WorktreeBinding;
  /** The folder that the shell started in. */
  identity: string | undefined;
  discussions: Set<string>;
  pty: IPty;
  /** Knows the screen while nobody shows it. Lives in memory only. */
  screen: headless.Terminal;
  serializer: SerializeAddon;
  view: View | undefined;
  /** Output that is on its way to the screen, in characters. */
  parsing: number;
  batch: string;
  batchTimer: NodeJS.Timeout | undefined;
  isPaused: boolean;
  exit: TerminalExit | undefined;
  stopping: Promise<boolean> | undefined;
  /** Marks what is started from this shell. */
  mark: string;
  /** What could not be stopped, such as a program that runs with sudo. */
  left: ProcessRow[];
}

const scrollback = 5000;
/** In milliseconds. The system hands over output in small pieces, and each would be a message of its own. */
const batchTime = 4;
/** In characters. Between the two, a program waits as it would for a slow terminal. */
const flow = { pause: 400_000, resume: 100_000 };

const idOf = ({ repositoryId, implementationId }: ImplementationKey) => JSON.stringify([repositoryId, implementationId]);
const keyOf = ({ repository, implementationId }: WorktreeBinding): ImplementationKey => ({ repositoryId: repository.id, implementationId });

/** One shell for each implementation, in its checkout. Views come and go, and the shell stays until it ends or is stopped. */
export class Terminals {
  readonly #options: TerminalsOptions;
  readonly #shell: { file: string; args: string[] };
  readonly #sessions = new Map<string, Session>();
  readonly #held = new Map<string, number>();
  /** Views whose checkout is still being checked. One that is hidden meanwhile must not appear afterwards. */
  readonly #opening = new Map<string, Opening>();
  #isClosed = false;

  constructor(options: TerminalsOptions) {
    this.#options = options;
    this.#shell = options.shell ?? { file: userInfo().shell || "/bin/zsh", args: ["-l"] };
  }

  async open(request: { discussionId: string; viewId: string; restart: boolean } & TerminalSize, viewer: TerminalViewer): Promise<OpenTerminalResult> {
    const opening: Opening = { owner: viewer.owner, isGone: false, typed: "" };
    this.#opening.set(request.viewId, opening);
    try {
      return await this.#open(request, viewer, opening);
    } finally {
      this.#opening.delete(request.viewId);
    }
  }

  async #open({ discussionId, viewId, restart, cols, rows }: Parameters<Terminals["open"]>[0], viewer: TerminalViewer, opening: Opening): Promise<OpenTerminalResult> {
    const workspace = await this.#options.resolve(discussionId);
    const id = workspace.status === "ready" ? idOf(keyOf(workspace.binding)) : undefined;
    const find = () => (workspace.status === "ready" ? this.#sessions.get(id!) : [...this.#sessions.values()].find(({ key }) => key.implementationId === workspace.implementationId));
    await find()?.stopping;

    // No waiting from here on, or two requests at once could start two shells.
    let session = find();
    const isRunning = session !== undefined && !session.exit;
    const refuse = (reason: string, message: string): OpenTerminalResult => {
      this.#record({ operation: "terminal.start", outcome: "refused", reason });
      return { status: "unavailable", message, canStop: isRunning };
    };
    if (this.#isClosed) return refuse("closing", "Octave is quitting.");
    // Also before a refusal, so the person can stop it from here.
    session?.discussions.add(discussionId);
    if (session && isRunning && session.identity !== folderIdentity(session.binding.path)) {
      return refuse("checkout-replaced", "The checkout of this terminal is gone or was replaced. Its shell still runs in the old folder. Stop it before you open another one.");
    }
    let notice: string | null = null;
    if (workspace.status === "unavailable") {
      // For example in the middle of a rebase, when this shell is what the person needs to finish it.
      if (!session || !isRunning) return refuse(workspace.code, workspace.message);
      notice = workspace.message;
    } else if (this.#held.has(id!)) return refuse("held", "This checkout is being cleaned up.");
    else if (!session || (restart && !isRunning)) {
      if (!isCheckoutOf(workspace.binding)) return refuse("checkout-changed", "The checkout of this implementation is missing or is not the expected one. No shell was started.");
      try {
        const next = this.#start(workspace.binding, { cols, rows });
        next.left = session?.left ?? [];
        session?.screen.dispose();
        session = next;
      } catch {
        this.#record({ operation: "terminal.start", outcome: "failed", reason: "spawn-failed" });
        return { status: "unavailable", message: "The shell did not start. Check the login shell of your account.", canStop: false };
      }
      this.#sessions.set(id!, session);
      this.#record({ operation: "terminal.start", outcome: "done" });
    }
    session.discussions.add(discussionId);
    if (!opening.isGone) {
      this.#show(session, { cols, rows }, { ...viewer, id: viewId, discussionId, waiting: 0, early: [], isAsleep: false, hasMissed: false });
      if (opening.typed !== "") this.input(viewId, opening.typed);
    }
    return { status: "open", branch: session.binding.branch, notice };
  }

  input(viewId: string, data: string) {
    const session = this.#shownBy(viewId);
    const opening = this.#opening.get(viewId);
    if (session && !session.exit) session.pty.write(data);
    else if (opening) opening.typed += data;
  }

  /** Whether anybody can see the window of the view. */
  setVisible(viewId: string, isVisible: boolean) {
    const session = this.#shownBy(viewId);
    const view = session?.view;
    if (!session || !view) return;
    // While it still sleeps, or what waits in the batch would go to the old screen, right before the new one that has it too.
    if (isVisible && view.hasMissed) this.#show(session, session.screen, view);
    view.isAsleep = !isVisible;
    this.#regulate(session);
  }

  resize(viewId: string, size: TerminalSize) {
    const session = this.#shownBy(viewId);
    if (session) resizeTo(session, size);
  }

  reportDrawn(viewId: string, count: number) {
    const session = this.#shownBy(viewId);
    if (!session) return;
    session.view!.waiting = Math.max(0, session.view!.waiting - count);
    this.#regulate(session);
  }

  hide(viewId: string) {
    const opening = this.#opening.get(viewId);
    if (opening) opening.isGone = true;
    const session = this.#shownBy(viewId);
    if (session) this.#leave(session);
  }

  /** For a page that reloads, crashes or closes. */
  hideAllOf(owner: unknown) {
    for (const opening of this.#opening.values()) if (opening.owner === owner) opening.isGone = true;
    for (const session of this.#sessions.values()) if (session.view?.owner === owner) this.#leave(session);
  }

  /** What runs in the terminal of an implementation, or null without a shell. An idle shell also blocks a cleanup. */
  async useOf(key: ImplementationKey): Promise<TerminalUse | null> {
    return (await this.inUse()).find((use) => idOf(use) === idOf(key)) ?? null;
  }

  /** Every shell that runs, also those that nobody shows. */
  async inUse(): Promise<TerminalUse[]> {
    const rows = await listProcesses();
    if (rows) for (const session of this.#sessions.values()) session.left = stillRunning(session.left, rows);
    return [...this.#sessions.values()].filter(isInUse).map(({ key, pty, exit, left }) => {
      // Without an answer, assume the worst, so nobody loses work without a question.
      if (!rows) return { ...key, foreground: "unknown", background: 0 };
      const { foreground, background } = exit ? { foreground: null, background: 0 } : activityOf(pty.pid, basename(this.#shell.file), rows);
      return { ...key, foreground, background: background + left.length };
    });
  }

  /** Whether any shell runs. For a moment that cannot wait, such as the start of quitting. */
  hasRunning() {
    return [...this.#sessions.values()].some(isInUse);
  }

  /** The person asked for it, or agreed to it. */
  async stopFor(discussionId: string) {
    const session = [...this.#sessions.values()].find(({ view, exit }) => !exit && view?.discussionId === discussionId) ?? this.#lastOf(discussionId);
    if (session) await this.#stop(session);
  }

  /**
   * Before a cleanup: stops the terminal, and keeps it from opening again until the returned function is called.
   * Ask `useOf` and the person first, because this does not. Fails when something could not be stopped.
   */
  async holdClosed(key: ImplementationKey): Promise<() => void> {
    const id = idOf(key);
    this.#held.set(id, (this.#held.get(id) ?? 0) + 1);
    let isHeld = true;
    const release = () => {
      if (!isHeld) return;
      isHeld = false;
      const count = this.#held.get(id)! - 1;
      if (count === 0) this.#held.delete(id);
      else this.#held.set(id, count);
    };
    const session = this.#sessions.get(id);
    if (session && !(await this.#stop(session))) {
      release();
      throw new Error("A program in the terminal could not be stopped");
    }
    return release;
  }

  /** The end of the app. Nothing can start afterwards. Resolves to whether everything ended. */
  async close(): Promise<boolean> {
    this.#isClosed = true;
    const results = await Promise.all([...this.#sessions.values()].map((session) => this.#stop(session)));
    for (const session of this.#sessions.values()) {
      clearTimeout(session.batchTimer);
      session.view = undefined;
      session.screen.dispose();
    }
    this.#sessions.clear();
    return results.every(Boolean);
  }

  #start(binding: WorktreeBinding, { cols, rows }: TerminalSize): Session {
    const mark = randomUUID();
    const env = { ...shellEnvironment(this.#options.env), [markVariable]: mark };
    const pty = loadPty().spawn(this.#shell.file, this.#shell.args, { name: "xterm-256color", cwd: binding.path, cols, rows, env });
    const screen = new headless.Terminal({ cols, rows, scrollback, allowProposedApi: true });
    const serializer = new SerializeAddon();
    screen.loadAddon(serializer);
    const session: Session = {
      key: keyOf(binding),
      binding,
      identity: folderIdentity(binding.path),
      discussions: new Set(),
      pty,
      screen,
      serializer,
      view: undefined,
      parsing: 0,
      batch: "",
      batchTimer: undefined,
      isPaused: false,
      exit: undefined,
      stopping: undefined,
      mark,
      left: [],
    };
    // Programs ask the terminal questions, such as where the cursor is, and some shells wait for the answer. The view
    // answers what it draws. This one answers what no view draws, which includes everything before its first screen.
    screen.onData((answer) => {
      if ((!session.view || session.view.early || session.view.isAsleep) && !session.exit) pty.write(answer);
    });
    pty.onData((data) => {
      session.batch += data;
      session.batchTimer ??= setTimeout(() => this.#deliver(session), batchTime);
    });
    pty.onExit(({ exitCode }) => {
      this.#deliver(session, true);
      session.exit = { reason: session.stopping ? "stopped" : "exited", code: exitCode };
      this.#record({ operation: "terminal.end", outcome: "done", reason: session.exit.reason });
      const { view } = session;
      if (view && !view.early) view.send({ viewId: view.id, type: "ended", exit: session.exit });
    });
    return session;
  }

  /** Keeps back a control sequence that has only half arrived, because a new view could not make sense of the rest. */
  #deliver(session: Session, isLast = false) {
    clearTimeout(session.batchTimer);
    session.batchTimer = undefined;
    const [data, rest] = isLast ? [session.batch, ""] : splitOpenSequence(session.batch);
    session.batch = rest;
    if (data === "" || this.#sessions.get(idOf(session.key)) !== session) return;
    session.parsing += data.length;
    session.screen.write(data, () => {
      session.parsing -= data.length;
      this.#regulate(session);
    });
    const { view } = session;
    if (view?.isAsleep) view.hasMissed = true;
    else if (view?.early) view.early.push(data);
    else if (view) sendOutput(view, data);
    this.#regulate(session);
  }

  #show(session: Session, size: TerminalSize, view: View) {
    session.view = view;
    resizeTo(session, size);
    this.#deliver(session);
    const early: string[] = [];
    view.early = early;
    view.hasMissed = false;
    view.waiting = 0;
    // Called when everything before it is on the screen. What comes later is in `early`.
    session.screen.write("", () => {
      // Another view, or this one once more.
      if (session.view !== view || view.early !== early) return;
      view.send({ viewId: view.id, type: "screen", data: drawScreen(session.screen, session.serializer, scrollback) });
      view.early = undefined;
      if (early.length > 0) sendOutput(view, early.join(""));
      if (session.exit) view.send({ viewId: view.id, type: "ended", exit: session.exit });
      this.#regulate(session);
    });
  }

  #leave(session: Session) {
    session.view = undefined;
    this.#regulate(session);
  }

  /** Ctrl+C still reaches a program that waits, because only its output is held back. */
  #regulate(session: Session) {
    if (session.exit) return;
    const { view } = session;
    const waiting = Math.max(session.parsing, view && !view.isAsleep ? view.waiting : 0);
    if (!session.isPaused && waiting > flow.pause) {
      session.isPaused = true;
      session.pty.pause();
    } else if (session.isPaused && waiting < flow.resume) {
      session.isPaused = false;
      session.pty.resume();
    }
  }

  #stop(session: Session): Promise<boolean> {
    if (!isInUse(session)) return Promise.resolve(true);
    session.stopping ??= endProcesses({ shell: session.exit ? undefined : session.pty.pid, mark: session.mark, left: session.left }).then(async (left) => {
      if (left) session.left = left.filter(({ pid }) => pid !== session.pty.pid);
      const isDone = left?.length === 0;
      // The shell is gone when its end was reported too. Until then, an answer could say that it still runs.
      for (let tries = 0; isDone && !session.exit && tries < 40; tries += 1) await new Promise((resolve) => setTimeout(resolve, 25));
      const hasEnded = isDone && session.exit !== undefined;
      this.#record({ operation: "terminal.stop", outcome: hasEnded ? "done" : "failed" });
      session.stopping = undefined;
      return hasEnded;
    });
    return session.stopping;
  }

  #shownBy(viewId: string) {
    return [...this.#sessions.values()].find(({ view }) => view?.id === viewId);
  }

  /** The newest one that this discussion has asked for, because it can go on to another implementation. */
  #lastOf(discussionId: string) {
    return [...this.#sessions.values()].findLast(({ discussions }) => discussions.has(discussionId));
  }

  #record(event: TerminalRecord) {
    this.#options.record?.(event);
  }
}

function isInUse({ exit, left }: Session) {
  return !exit || left.length > 0;
}

function sendOutput(view: View, data: string) {
  view.waiting += data.length;
  view.send({ viewId: view.id, type: "output", data });
}

function resizeTo({ pty, screen, exit }: Session, { cols, rows }: TerminalSize) {
  if (screen.cols === cols && screen.rows === rows) return;
  screen.resize(cols, rows);
  try {
    if (!exit) pty.resize(cols, rows);
  } catch {
    // It has just ended, and its end is about to be reported.
  }
}
