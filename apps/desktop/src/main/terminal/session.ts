import { randomUUID } from "node:crypto";
import type { TerminalEvent, TerminalSize } from "@octave/contracts/terminal";
import headless from "@xterm/headless";
import type { IPty } from "node-pty";
import { shellEnvironment } from "./environment.ts";
import { markVariable, type ProcessRow } from "./process-tree.ts";
import { loadPty } from "./pty.ts";
import { clearAroundLine, drawScreen, dropScrollback, splitOpenSequence } from "./screen.ts";
import { SerializeAddon } from "./serialize-addon.js";

/** Whoever shows a terminal. `owner` is the page, because one that is gone cannot hide its views. */
export interface TerminalViewer {
  owner: unknown;
  send: (event: TerminalEvent) => void;
}

export interface View extends TerminalViewer {
  id: string;
  /** Sent, but not drawn yet. In characters. */
  waiting: number;
  /** What arrives before the first screen is ready. */
  early: string[] | undefined;
  /** The window is minimized or covered. Its page draws very slowly then, and a program would have to wait for it. */
  isAsleep: boolean;
  hasMissed: boolean;
}

export const viewFrom = (id: string, viewer: TerminalViewer): View => ({ ...viewer, id, waiting: 0, early: [], isAsleep: false, hasMissed: false });

const scrollback = 5000;
/** In milliseconds. The system hands over output in small pieces, and each would be a message of its own. */
const batchTime = 4;
/** In characters. Between the two, a program waits as it would for a slow terminal. */
const flow = { pause: 400_000, resume: 100_000 };

/** With it, the line editor of a shell clears the screen, and draws its whole prompt and what is typed again. */
const redrawKey = "\f";
const erase = "\x7f";
/** How long the shell has for that. In milliseconds. */
const redrawTime = 300;
// oxlint-disable-next-line no-control-regex -- the shell clears with control sequences
const clearing = /\x1b\[H\x1b\[[02]?J/;

/**
 * Runs the shell as its child, reports how it ended, and then waits without doing anything. When the first process of
 * a terminal ends, the system takes the terminal from all others, and a program that the shell left behind could not be
 * found any more. `SHLVL` would count this script as a shell.
 */
const keeper = `trap : INT QUIT TSTP
unset SHLVL
token=$1
shift
exec 3>&2 2>/dev/null
"$@" 2>&3 3>&-
code=$?
trap '' TTOU HUP
printf '\\033]6973;%s;%d\\033\\\\' "$token" "$code"
trap - HUP
while :; do kill -STOP $$; done`;

/** After a program that did not clean up: no second screen, no mouse, no cursor, plain text, and the start of a new line. */
function calm({ buffer: { active } }: headless.Terminal) {
  const isSecond = active.type === "alternate";
  return `${isSecond ? "\x1b[?1049l" : ""}\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?2004l\x1b7\x1b[r\x1b8\x1b[0m\x1b[?25l${isSecond || active.cursorX > 0 ? "\r\n" : ""}`;
}

interface SessionOptions {
  file: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  base: NodeJS.ProcessEnv | undefined;
  size: TerminalSize;
  /** Stands above the output. */
  intro: string;
  onOutput: () => void;
  /** The shell or the command has ended. What it started can still run. */
  onEnded: (code: number) => void;
}

/** One pseudo terminal with its screen. Views come and go, and it stays until it ends or is stopped. */
export class Session {
  /** Marks what is started from here. */
  readonly mark = randomUUID();
  readonly startedAt = Date.now();
  readonly keeper: number;
  /** All that was seen here, as far as it still runs. */
  known: ProcessRow[] = [];
  hasInput = false;
  readonly #options: SessionOptions;
  readonly #pty: IPty;
  /** Knows the screen while nobody shows it. Lives in memory only. */
  readonly #screen: headless.Terminal;
  readonly #serializer = new SerializeAddon();
  readonly #marker: RegExp;
  #view: View | undefined;
  /** Output that is on its way to the screen, in characters. */
  #parsing = 0;
  #batch = "";
  #batchTimer: NodeJS.Timeout | undefined;
  /** Typed while the screen is being cleared. It has to reach the terminal after the key that draws the prompt. */
  #typed: string | undefined;
  /** Gets the next output first, and gives what is to be shown of it. */
  #answer: ((data: string) => string) | undefined;
  /** Output waits in the batch until the place of the cursor is known and used. */
  #isHeld = false;
  #isPaused = false;
  #hasEnded = false;
  /** The keeper is gone, and nothing can be sent to the terminal any more. */
  #isGone = false;
  #isDisposed = false;

  constructor(options: SessionOptions) {
    this.#options = options;
    const token = randomUUID();
    // oxlint-disable-next-line no-control-regex -- the marker is a control sequence
    this.#marker = new RegExp(`\\x1b\\]6973;${token};(\\d+)\\x1b\\\\`);
    const env = { ...shellEnvironment(options.base), ...options.env, [markVariable]: this.mark };
    this.#pty = loadPty().spawn("/bin/sh", ["-c", keeper, "octave-terminal", token, options.file, ...options.args], { name: "xterm-256color", cwd: options.cwd, ...options.size, env });
    this.keeper = this.#pty.pid;
    this.#screen = new headless.Terminal({ ...options.size, scrollback, allowProposedApi: true });
    this.#screen.loadAddon(this.#serializer);
    if (options.intro !== "") this.#write(options.intro);
    // Programs ask the terminal questions, such as where the cursor is, and some shells wait for the answer. The view
    // answers what it draws. This one answers what no view draws, which includes everything before its first screen.
    this.#screen.onData((answer) => {
      if (!this.#view || this.#view.early || this.#view.isAsleep) this.#send(answer);
    });
    this.#pty.onData((data) => {
      this.#batch += data;
      this.#batchTimer ??= setTimeout(() => this.#deliver(), batchTime);
    });
    this.#pty.onExit(({ exitCode, signal }) => {
      this.#deliver(true);
      this.#isGone = true;
      this.#end(signal ? 128 + signal : exitCode);
    });
  }

  /** The shell or the command. */
  get hasEnded() {
    return this.#hasEnded;
  }

  get isGone() {
    return this.#isGone;
  }

  get size(): TerminalSize {
    return { cols: this.#screen.cols, rows: this.#screen.rows };
  }

  get view() {
    return this.#view;
  }

  input(data: string) {
    this.hasInput = true;
    if (this.#typed === undefined) this.#send(data);
    else this.#typed += data;
  }

  /**
   * Removes the output and what was scrolled away. It goes through the output, so the view and the copy here stay the
   * same. Only a shell that waits for a command knows how many lines its prompt has, so it draws that itself.
   */
  async clear(isShellWaiting: () => Promise<boolean>) {
    if (this.#typed !== undefined) return;
    this.#typed = "";
    try {
      if ((await isShellWaiting()) && (await this.#redrawPrompt())) return;
      await this.#keepLine();
    } finally {
      const typed = this.#typed;
      this.#typed = undefined;
      if (typed !== "") this.#send(typed);
    }
  }

  resize({ cols, rows }: TerminalSize) {
    if (this.#screen.cols === cols && this.#screen.rows === rows) return;
    this.#screen.resize(cols, rows);
    try {
      if (!this.#isGone) this.#pty.resize(cols, rows);
    } catch {
      // It has just ended, and its end is about to be reported.
    }
  }

  /** A line of Octave below the output. The program that wrote it has ended. */
  note(text: string) {
    if (this.#isDisposed) return;
    this.#deliver();
    // Known only when all before it is on the screen.
    this.#screen.write("", () => {
      if (!this.#isDisposed) this.#write(`${calm(this.#screen)}\r\n${text}\r\n`);
    });
  }

  show(size: TerminalSize, view: View) {
    this.#view = view;
    this.resize(size);
    this.#deliver();
    const early: string[] = [];
    view.early = early;
    view.hasMissed = false;
    view.waiting = 0;
    // Called when everything before it is on the screen. What comes later is in `early`.
    this.#screen.write("", () => {
      // Another view, or this one once more.
      if (this.#view !== view || view.early !== early || this.#isDisposed) return;
      view.send({ viewId: view.id, type: "screen", data: drawScreen(this.#screen, this.#serializer, scrollback) });
      view.early = undefined;
      if (early.length > 0) sendOutput(view, early.join(""));
      this.#regulate();
    });
  }

  leave() {
    this.#view = undefined;
    this.#regulate();
  }

  setVisible(isVisible: boolean) {
    const view = this.#view;
    if (!view) return;
    // While it still sleeps, or what waits in the batch would go to the old screen, right before the new one that has it too.
    if (isVisible && view.hasMissed) this.show(this.size, view);
    view.isAsleep = !isVisible;
    this.#regulate();
  }

  reportDrawn(count: number) {
    if (!this.#view) return;
    this.#view.waiting = Math.max(0, this.#view.waiting - count);
    this.#regulate();
  }

  dispose() {
    this.#isDisposed = true;
    this.#isHeld = false;
    clearTimeout(this.#batchTimer);
    this.#view = undefined;
    this.#screen.dispose();
    // One that waits for a slow page could not end.
    if (this.#isPaused && !this.#isGone) this.#pty.resume();
    this.#isPaused = false;
  }

  #send(data: string) {
    if (!this.#hasEnded && !this.#isGone) this.#pty.write(data);
  }

  /** Resolves to whether the shell did it. Some have another use for the key, and vi mode in bash takes it as text. */
  #redrawPrompt(): Promise<boolean> {
    this.#deliver();
    return new Promise((done) => {
      const finish = (isRedrawn: boolean) => {
        clearTimeout(timer);
        this.#answer = undefined;
        done(isRedrawn);
      };
      const timer = setTimeout(() => {
        // The prompt can be here already, and wait in the batch. Removed as old output, it would lose its first lines.
        this.#deliver();
        finish(false);
      }, redrawTime);
      this.#answer = (data) => {
        const isRedrawn = clearing.test(data);
        if (!isRedrawn && data.startsWith("^L")) this.#send(erase);
        finish(isRedrawn);
        return isRedrawn ? `${dropScrollback}${data}` : data;
      };
      this.#send(redrawKey);
    });
  }

  #keepLine(): Promise<void> {
    if (this.#isDisposed) return Promise.resolve();
    this.#deliver();
    this.#isHeld = true;
    return new Promise((done) => {
      this.#screen.write("", () => {
        this.#isHeld = false;
        if (!this.#isDisposed) {
          this.#write(clearAroundLine(this.#screen));
          this.#deliver(this.#isGone);
        }
        done();
      });
    });
  }

  #end(code: number) {
    if (this.#hasEnded) return;
    this.#hasEnded = true;
    this.#options.onEnded(code);
  }

  /** Keeps back a control sequence that has only half arrived, because a new view could not make sense of the rest. */
  #deliver(isLast = false) {
    clearTimeout(this.#batchTimer);
    this.#batchTimer = undefined;
    if (this.#isHeld) return;
    const [data, rest] = isLast ? [this.#batch, ""] : splitOpenSequence(this.#batch);
    this.#batch = rest;
    if (this.#isDisposed) {
      const end = this.#marker.exec(data);
      if (end) this.#end(Number(end[1]));
      return;
    }
    if (data === "") return;
    const end = this.#marker.exec(data);
    const shown = end ? data.replace(end[0], "") : data;
    this.#write(this.#answer?.(shown) ?? shown);
    this.#options.onOutput();
    if (end) this.#end(Number(end[1]));
  }

  #write(data: string) {
    if (data === "") return;
    this.#parsing += data.length;
    this.#screen.write(data, () => {
      this.#parsing -= data.length;
      if (!this.#isDisposed) this.#regulate();
    });
    const view = this.#view;
    if (view?.isAsleep) view.hasMissed = true;
    else if (view?.early) view.early.push(data);
    else if (view) sendOutput(view, data);
    this.#regulate();
  }

  /** Ctrl+C still reaches a program that waits, because only its output is held back. */
  #regulate() {
    if (this.#isGone) return;
    const waiting = Math.max(this.#parsing, this.#view && !this.#view.isAsleep ? this.#view.waiting : 0);
    if (!this.#isPaused && waiting > flow.pause) {
      this.#isPaused = true;
      this.#pty.pause();
    } else if (this.#isPaused && waiting < flow.resume) {
      this.#isPaused = false;
      this.#pty.resume();
    }
  }
}

function sendOutput(view: View, data: string) {
  view.waiting += data.length;
  view.send({ viewId: view.id, type: "output", data });
}
