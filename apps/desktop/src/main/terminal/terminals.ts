import { randomUUID } from "node:crypto";
import { userInfo } from "node:os";
import { basename, join } from "node:path";
import {
  describeRun,
  type CloseTabResult,
  type CommandDraft,
  type CommandSummary,
  type PortAnswer,
  type PortHolder,
  type RunResult,
  type SavedCommand,
  type SaveCommandResult,
  type ScriptSuggestions,
  type StartShellResult,
  type TerminalEvent,
  type TerminalPlace,
  type TerminalPlaceAnswer,
  type TerminalSize,
  type TerminalSpace,
  type TerminalTab,
} from "@octave/contracts/terminal";
import { SavedCommands } from "./commands.ts";
import { Ledger } from "./ledger.ts";
import { freePort, isTaken, listenersOn } from "./ports.ts";
import { closing, endPrograms, endTerminal, hasKeyboard, interrupting, isEditingLine, knownShells, listDetached, listProcesses, ownedBy, programsOf, type ProcessRow } from "./process-tree.ts";
import { readScripts } from "./scripts.ts";
import { Session, viewFrom, type TerminalViewer } from "./session.ts";
import { branchOf, isCheckoutOf, isFolder } from "./workspace.ts";

/** Only fixed words and numbers. Nothing that a shell prints or a person types. */
export interface TerminalRecord {
  operation: "terminal.start" | "terminal.stop" | "terminal.end";
  outcome: "done" | "refused" | "failed";
  reason?: string;
}

/** What a person would lose. */
export interface RunningProgram {
  discussionId: string;
  title: string;
  name: string;
  port: number | null;
}

export interface TerminalsOptions {
  /** Belongs to the core, which knows the folders and checks a checkout on every call. */
  resolve: (place: TerminalPlace) => Promise<TerminalPlaceAnswer>;
  /** For the saved commands, and for what has to be ended after a crash. */
  folder: string;
  record?: (event: TerminalRecord) => void;
  /** Programs that could not be ended, by name. */
  onLeft?: (names: string[]) => void;
  /** The login shell of the person. Tests choose one without personal settings. */
  shell?: { file: string; args: string[] };
  env?: NodeJS.ProcessEnv;
}

type ReadyPlace = Extract<TerminalPlaceAnswer, { status: "ready" }>;

interface Tab extends TerminalTab {
  session: Session;
  /** The port settings that `port` was chosen with. A restart keeps the port as long as they are the same. */
  portSettings: string;
  /** What the last check saw in a shell. A program counts from the second time on, so the helpers of a prompt do not. */
  seen: Set<number>;
  /** The command has ended with this code, and something that it started has not. */
  endedWith: number | undefined;
}

interface Space extends TerminalPlace {
  title: string;
  repositoryName: string;
  /** The folder of the repository, which the saved commands belong to. */
  repository: string;
  tabs: Tab[];
}

interface Holder extends PortHolder {
  stop: () => Promise<boolean>;
}

/** How long after some output to look at what runs, and how often while something runs. In milliseconds. */
const pace = { soon: 400, busy: 1000, steady: 2000 };

/**
 * After this, a busy computer does not know in time what has the keyboard, and only the last line of a prompt stays.
 * Starting `ps` can take more than a second then. What is typed meanwhile waits. In milliseconds.
 */
const lookTime = 5000;

const keyOf = ({ discussionId, repositoryId }: TerminalPlace) => JSON.stringify([discussionId, repositoryId]);
// oxlint-disable-next-line no-control-regex -- a name must not control the terminal
const plain = (text: string) => text.replaceAll(/[\x00-\x1f\x7f-\x9f]/g, " ");
const accent = (text: string) => `\x1b[38;2;89;69;182m${plain(text)}\x1b[0m`;
const dim = (text: string) => `\x1b[90m${plain(text)}\x1b[0m`;
const bad = (text: string) => `\x1b[31m${plain(text)}\x1b[0m`;
/** As the window counts them. */
function nextShellName(tabs: readonly TerminalTab[]) {
  const numbers = tabs.filter(({ commandId }) => commandId === null).map(({ name }) => Number(/\d+$/.exec(name)?.[0] ?? 1));
  return numbers.length === 0 ? "Shell" : `Shell ${Math.max(...numbers) + 1}`;
}
const unique = (names: string[]) => [...new Set(names)];

/** The shells and commands of every discussion. Views come and go, and a program stays until it ends or is stopped. */
export class Terminals {
  readonly #options: TerminalsOptions;
  readonly #shell: { file: string; args: string[] };
  readonly #commands: SavedCommands;
  readonly #ledger: Ledger;
  readonly #spaces = new Map<string, Space>();
  /** With their discussion. Also those whose tab is gone and that are still ending, or could not be ended. */
  readonly #sessions = new Map<Session, string>();
  readonly #endings = new Map<Session, Promise<string[]>>();
  readonly #followers = new Map<unknown, (event: TerminalEvent) => void>();
  /** Views of shells whose folder is still being checked, with what is typed meanwhile. */
  readonly #opening = new Map<string, { owner: unknown; typed: string; isGone: boolean }>();
  readonly #repositories = new Map<string, string>();
  readonly #held = new Map<string, number>();
  /** Goes up when the terminals of a discussion, or all, are ended. What was asked for before must not start after it. */
  readonly #ended = new Map<string, number>();
  #allEnded = 0;
  #isClosed = false;
  /** One start at a time, or two could choose the same port. */
  #starting: Promise<unknown> = Promise.resolve();
  #published = "[]";
  #isPublishing = false;
  #timer: NodeJS.Timeout | undefined;
  #due = Infinity;

  constructor(options: TerminalsOptions) {
    this.#options = options;
    this.#shell = options.shell ?? { file: userInfo().shell || "/bin/zsh", args: ["-l"] };
    this.#commands = new SavedCommands(join(options.folder, "terminal-commands.json"));
    this.#ledger = new Ledger(join(options.folder, "terminal-processes.json"));
  }

  /** Ends what a crash has left. Before the first terminal starts. */
  async recover() {
    this.#reportLeft(await this.#ledger.recover());
  }

  // What the window sees

  follow(owner: unknown, send: (event: TerminalEvent) => void): TerminalSpace[] {
    this.#followers.set(owner, send);
    return this.#state();
  }

  /** The page is gone. */
  forget(owner: unknown) {
    this.#followers.delete(owner);
    for (const opening of this.#opening.values()) if (opening.owner === owner) opening.isGone = true;
    for (const session of this.#withScreen()) if (session.view?.owner === owner) session.leave();
  }

  show(tabId: string, viewId: string, size: TerminalSize, viewer: TerminalViewer) {
    this.#find(tabId)?.tab.session.show(size, viewFrom(viewId, viewer));
  }

  input(viewId: string, data: string) {
    const session = this.#shownBy(viewId);
    const opening = this.#opening.get(viewId);
    if (session) session.input(data);
    else if (opening) opening.typed += data;
  }

  /** Without the output and what was scrolled away. */
  async clear(viewId: string) {
    const tab = [...this.#spaces.values()].flatMap(({ tabs }) => tabs).find(({ session }) => session.view?.id === viewId);
    await tab?.session.clear(() => Promise.race([this.#isShellWaiting(tab), new Promise<boolean>((done) => setTimeout(() => done(false), lookTime))]));
  }

  /** Whether everything typed now goes to the line that the shell is editing. False when that cannot be known. */
  async #isShellWaiting({ commandId, session }: Tab): Promise<boolean> {
    if (commandId !== null || session.hasEnded) return false;
    const rows = await listProcesses();
    if (!rows) return false;
    const owned = ownedBy(this.#knownOf(session, rows), session.keeper, rows);
    const shell = owned.find(({ parent }) => parent === session.keeper);
    return shell !== undefined && hasKeyboard(shell.pid, basename(this.#shell.file), owned) && (await isEditingLine(shell.tty));
  }

  /** Whether anybody can see the window of the view. */
  setVisible(viewId: string, isVisible: boolean) {
    this.#shownBy(viewId)?.setVisible(isVisible);
  }

  resize(viewId: string, size: TerminalSize) {
    this.#shownBy(viewId)?.resize(size);
  }

  reportDrawn(viewId: string, count: number) {
    this.#shownBy(viewId)?.reportDrawn(count);
  }

  hide(viewId: string) {
    const opening = this.#opening.get(viewId);
    if (opening) opening.isGone = true;
    this.#shownBy(viewId)?.leave();
  }

  // Places and saved commands

  async folderOf(place: TerminalPlace): Promise<{ path: string; branch: string | null } | null> {
    const answer = await this.#options.resolve(place);
    if (answer.status === "unavailable") return null;
    const path = folderIn(answer);
    return { path, branch: answer.checkout?.branch ?? branchOf(path) };
  }

  async listCommands(place: TerminalPlace): Promise<CommandSummary[]> {
    const repository = await this.#repositoryOf(place);
    return repository === undefined ? [] : this.#commands.list(repository).map(({ id, name, command, port }) => ({ id, name, command, port }));
  }

  async getCommand(place: TerminalPlace, id: string): Promise<SavedCommand | null> {
    const repository = await this.#repositoryOf(place);
    return (repository !== undefined && this.#commands.find(repository, id)) || null;
  }

  async saveCommand(place: TerminalPlace, id: string | null, draft: CommandDraft): Promise<SaveCommandResult> {
    const repository = await this.#repositoryOf(place);
    if (repository === undefined) return { status: "rejected", message: "The repository of this command is not part of the project any more." };
    const result = this.#commands.save(repository, id, draft);
    if (result.status === "saved") for (const { tab } of this.#runsOf(repository, result.id)) tab.name = draft.name.trim();
    this.#publish();
    return result;
  }

  /** Its runs go too, because nothing could start them again. */
  async deleteCommand(place: TerminalPlace, id: string) {
    const repository = await this.#repositoryOf(place);
    if (repository === undefined) return;
    this.#commands.delete(repository, id);
    for (const { space, tab } of this.#runsOf(repository, id)) void this.#remove(space, tab, interrupting);
  }

  async getScripts(place: TerminalPlace): Promise<ScriptSuggestions> {
    const answer = await this.#options.resolve(place);
    return answer.status === "ready" ? readScripts(folderIn(answer)) : { file: null, scripts: [] };
  }

  // Shells and commands

  async startShell({ tabId, viewId, cols, rows, ...place }: { tabId: string; viewId: string } & TerminalPlace & TerminalSize, viewer: TerminalViewer): Promise<StartShellResult> {
    const opening = { owner: viewer.owner, typed: "", isGone: false };
    this.#opening.set(viewId, opening);
    try {
      const ready = await this.#enter(place);
      if ("message" in ready) return ready;
      const { space, answer } = ready;
      let tab = space.tabs.find(({ id }) => id === tabId);
      if (!tab) {
        const session = this.#open(() => tab!, space, { file: this.#shell.file, args: this.#shell.args, cwd: folderIn(answer), env: {}, size: { cols, rows }, intro: "" });
        if (!session) return { status: "unavailable", message: "The shell did not start. Check the login shell of your account." };
        tab = { id: tabId, commandId: null, name: nextShellName(space.tabs), command: null, status: "idle", code: null, programs: [], port: null, isEnding: false, session, portSettings: "", seen: new Set(), endedWith: undefined };
        space.tabs.push(tab);
        this.#publish();
      }
      if (!opening.isGone) tab.session.show({ cols, rows }, viewFrom(viewId, viewer));
      if (opening.typed !== "") tab.session.input(opening.typed);
      return { status: "started" };
    } finally {
      this.#opening.delete(viewId);
    }
  }

  /** Starts a saved command, or shows the run that is there already. */
  run({ commandId, answer, cols, rows, ...place }: { commandId: string; answer: PortAnswer | null } & TerminalPlace & TerminalSize): Promise<RunResult> {
    const endedBefore = this.#endCount(place.discussionId);
    const findRun = () => this.#spaces.get(keyOf(place))?.tabs.find((tab) => tab.commandId === commandId);
    const replaces = findRun()?.id;
    return this.#inTurn(async () => {
      const before = findRun();
      if (before?.status === "running" && !before.isEnding) return { status: "started", tabId: before.id };
      return this.#start(place, commandId, { endedBefore, answer, size: { cols, rows }, replaces, isRestart: false });
    });
  }

  /** Ends a command that runs, and starts it again on the port that it has. */
  restart(tabId: string, answer: PortAnswer | null): Promise<RunResult> {
    const discussionId = this.#find(tabId)?.space.discussionId ?? "";
    const endedBefore = this.#endCount(discussionId);
    return this.#inTurn(async () => {
      const found = this.#find(tabId);
      if (!found || found.tab.commandId === null) return { status: "unavailable", message: "This command is not in the terminal any more." };
      const { space, tab } = found;
      if (tab.status === "running" && (await this.#stopRun(tab, null)).length > 0) return { status: "unavailable", message: `“${tab.name}” could not be stopped, so it was not started again.` };
      return this.#start(space, tab.commandId!, { endedBefore, answer, size: tab.session.size, replaces: tabId, isRestart: true });
    });
  }

  /** A command and all that it started. In a shell only what has the keyboard, as with Ctrl+C. */
  async stop(tabId: string) {
    const tab = this.#find(tabId)?.tab;
    if (!tab || tab.status !== "running") return;
    if (tab.commandId === null) tab.session.input("\x03");
    else await this.#stopRun(tab, dim("Stopped"));
  }

  async closeTab(tabId: string, isConfirmed: boolean): Promise<CloseTabResult> {
    if (!isConfirmed) {
      await this.#check(true);
      const tab = this.#find(tabId)?.tab;
      if (tab?.status === "running") return { status: "in-use", programs: tab.commandId === null ? unique(tab.programs) : [tab.name] };
    }
    const found = this.#find(tabId);
    if (found) void this.#remove(found.space, found.tab, closing);
    return { status: "closed" };
  }

  order(place: TerminalPlace, tabIds: string[]) {
    const space = this.#spaces.get(keyOf(place));
    if (!space) return;
    // One that has just been opened is not in the list yet, and stays at the end.
    const at = ({ id }: Tab) => (tabIds.includes(id) ? tabIds.indexOf(id) : Infinity);
    space.tabs = space.tabs.toSorted((left, right) => (at(left) === at(right) ? 0 : at(left) - at(right)));
    this.#publish();
  }

  // The end

  /** What runs now, looked up again. A shell that waits for a command is not part of it. */
  async running(discussionId?: string): Promise<RunningProgram[]> {
    await this.#check(true);
    return [...this.#spaces.values()]
      .filter((space) => discussionId === undefined || space.discussionId === discussionId)
      .flatMap((space) => space.tabs.filter(({ status }) => status === "running").map((tab) => ({ discussionId: space.discussionId, title: space.title, name: tab.commandId === null ? unique(tab.programs).join(", ") : tab.name, port: tab.port })));
  }

  /** For a moment that cannot wait, such as the start of quitting. */
  hasOpen() {
    return this.#sessions.size > 0;
  }

  /** Without a question. Resolves to the names of what could not be ended. */
  async endDiscussion(discussionId: string): Promise<string[]> {
    this.#ended.set(discussionId, (this.#ended.get(discussionId) ?? 0) + 1);
    return this.#endAllOf((id) => id === discussionId);
  }

  /** Without a question. Something new can start at once. */
  async endAll(): Promise<string[]> {
    this.#allEnded += 1;
    return this.#endAllOf(() => true);
  }

  /**
   * Before a cleanup: ends the terminals of a discussion, and keeps them from opening again until the returned function
   * is called. Ask `running` and the person first, because this does not. Fails when something could not be ended.
   */
  async holdClosed(discussionId: string): Promise<() => void> {
    this.#held.set(discussionId, (this.#held.get(discussionId) ?? 0) + 1);
    let isHeld = true;
    const release = () => {
      if (!isHeld) return;
      isHeld = false;
      const count = this.#held.get(discussionId)! - 1;
      if (count === 0) this.#held.delete(discussionId);
      else this.#held.set(discussionId, count);
    };
    const left = await this.endDiscussion(discussionId);
    if (left.length === 0) return release;
    release();
    throw new Error(`${left.join(", ")} could not be ended`);
  }

  /** The end of the app. Nothing can start afterwards. Resolves to the names of what could not be ended. */
  async close(): Promise<string[]> {
    this.#isClosed = true;
    const left = await this.endAll();
    clearTimeout(this.#timer);
    this.#followers.clear();
    return left;
  }

  async #endAllOf(isMeant: (discussionId: string) => boolean) {
    for (const space of [...this.#spaces.values()]) if (isMeant(space.discussionId)) for (const tab of [...space.tabs]) void this.#remove(space, tab, closing);
    // With what is ending already, and what an earlier try could not end.
    const left = await Promise.all([...this.#sessions].filter(([, discussionId]) => isMeant(discussionId)).map(([session]) => this.#end(session, closing)));
    return unique(left.flat());
  }

  /** From the line at once. What runs in it ends in the background. */
  async #remove(space: Space, tab: Tab, steps: typeof closing): Promise<string[]> {
    space.tabs = space.tabs.filter((other) => other !== tab);
    if (space.tabs.length === 0) this.#spaces.delete(keyOf(space));
    this.#publish();
    tab.session.dispose();
    return this.#end(tab.session, steps);
  }

  #end(session: Session, steps: typeof closing): Promise<string[]> {
    const current = this.#endings.get(session);
    if (current) return current;
    if (!this.#sessions.has(session)) return Promise.resolve([]);
    const ending = endTerminal({ keeper: session.isGone ? undefined : session.keeper, marks: [session.mark], known: session.known, since: session.startedAt, steps }).then(async (left) => {
      // The end of the first process is reported a moment later.
      for (let tries = 0; left?.length === 0 && !session.isGone && tries < 40; tries += 1) await new Promise((resolve) => setTimeout(resolve, 25));
      const names = left ? unique(left.filter(({ pid }) => pid !== session.keeper).map(({ name }) => name)) : session.isGone ? [] : ["A program in the terminal"];
      session.known = left ?? session.known;
      this.#endings.delete(session);
      // What is left stays on the list, so a later start can try again.
      if (names.length === 0) this.#sessions.delete(session);
      this.#record({ operation: "terminal.stop", outcome: names.length === 0 ? "done" : "failed" });
      this.#writeLedger();
      this.#reportLeft(names);
      return names;
    });
    this.#endings.set(session, ending);
    return ending;
  }

  #reportLeft(names: string[]) {
    if (names.length > 0) this.#options.onLeft?.(unique(names));
  }

  // Starting

  #inTurn<Result>(task: () => Promise<Result>): Promise<Result> {
    const result = this.#starting.then(task);
    this.#starting = result.catch(() => {});
    return result;
  }

  /** Checks the folder, and gives the terminal that a shell or a command starts in. No waiting between this and the start. */
  async #enter(place: TerminalPlace): Promise<{ space: Space; answer: ReadyPlace } | { status: "unavailable"; message: string }> {
    const refuse = (reason: string, message: string) => {
      this.#record({ operation: "terminal.start", outcome: "refused", reason });
      return { status: "unavailable" as const, message };
    };
    const endedBefore = this.#endCount(place.discussionId);
    const answer = await this.#options.resolve(place);
    if (this.#isClosed) return refuse("closing", "Octave is quitting.");
    if (this.#held.has(place.discussionId)) return refuse("held", "This checkout is being cleaned up.");
    if (this.#endCount(place.discussionId) !== endedBefore) return refuse("ended", "The terminal was closed meanwhile.");
    if (answer.status === "unavailable") return refuse(answer.code, answer.message);
    const { checkout, repository, title } = answer;
    if (checkout && !isCheckoutOf({ ...checkout, repository: checkout })) return refuse("checkout-changed", "The checkout of this implementation is missing or is not the expected one. Nothing was started.");
    if (!checkout && !isFolder(repository.path)) return refuse("folder-missing", `The folder of ${repository.name} is missing. Nothing was started.`);
    const key = keyOf(place);
    const space: Space = this.#spaces.get(key) ?? { discussionId: place.discussionId, repositoryId: place.repositoryId, title, repositoryName: repository.name, repository: repository.path, tabs: [] };
    Object.assign(space, { title, repositoryName: repository.name, repository: repository.path });
    this.#spaces.set(key, space);
    return { space, answer };
  }

  #endCount(discussionId: string) {
    return this.#allEnded + (this.#ended.get(discussionId) ?? 0);
  }

  async #start(place: TerminalPlace, commandId: string, { endedBefore, answer, size, replaces, isRestart }: { endedBefore: number; answer: PortAnswer | null; size: TerminalSize; replaces: string | undefined; isRestart: boolean }): Promise<RunResult> {
    const closed: RunResult = { status: "unavailable", message: "The terminal was closed meanwhile." };
    const repository = await this.#repositoryOf(place);
    if (this.#endCount(place.discussionId) !== endedBefore) return closed;
    const command = repository === undefined ? undefined : this.#commands.find(repository, commandId);
    if (!command) return { status: "unavailable", message: "This command was deleted. Add it again if you still need it." };
    const findRun = () => this.#spaces.get(keyOf(place))?.tabs.find((tab) => tab.commandId === commandId);

    const portSettings = JSON.stringify(command.port);
    const earlier = findRun();
    if (earlier) await this.#endings.get(earlier.session);
    const kept = isRestart && earlier?.portSettings === portSettings ? earlier.port : null;
    const chosen = await this.#choosePort(command, kept, answer);
    if ("status" in chosen) return chosen;

    const ready = await this.#enter(place);
    if ("message" in ready) return ready;
    const { space, answer: resolved } = ready;
    const before = findRun();
    if (this.#endCount(place.discussionId) !== endedBefore) {
      this.#dropIfEmpty(space);
      return closed;
    }
    if (replaces !== undefined && before?.id !== replaces) {
      this.#dropIfEmpty(space);
      return { status: "removed" };
    }
    const shell = knownShells.has(basename(this.#shell.file)) ? this.#shell : { file: "/bin/zsh", args: ["-l"] };
    const notes = [accent(`$ ${describeRun(command, chosen.port)}`), ...(isRestart ? [dim("Restarted")] : []), ...(chosen.note === null ? [] : [dim(chosen.note)])];
    const env = Object.fromEntries([...command.env.map(({ name, value }) => [name, value] as const), ...(command.port?.passes ? [[command.port.variable, String(chosen.port)] as const] : [])]);
    let tab: Tab;
    const session = this.#open(() => tab, space, { file: shell.file, args: [...shell.args.filter((arg) => arg !== "-i"), "-i", "-c", command.command], cwd: folderIn(resolved), env, size: before?.session.size ?? size, intro: `${notes.join("\r\n")}\r\n\r\n` });
    if (!session) return { status: "unavailable", message: "The command did not start. Check the login shell of your account." };
    tab = { id: before?.id ?? randomUUID(), commandId, name: command.name, command: command.command, status: "running", code: null, programs: [], port: chosen.port, isEnding: false, session, portSettings, seen: new Set(), endedWith: undefined };
    if (before) {
      const view = before.session.view;
      space.tabs = space.tabs.map((other) => (other === before ? tab : other));
      before.session.dispose();
      void this.#end(before.session, closing);
      if (view) session.show(session.size, view);
    } else space.tabs.push(tab);
    this.#publish();
    return { status: "started", tabId: tab.id };
  }

  #dropIfEmpty(space: Space) {
    if (space.tabs.length === 0) this.#spaces.delete(keyOf(space));
  }

  /** `tabOf` is asked later, because the tab needs the session. */
  #open(tabOf: () => Tab, space: Space, options: { file: string; args: string[]; cwd: string; env: Record<string, string>; size: TerminalSize; intro: string }): Session | undefined {
    try {
      const session: Session = new Session({
        ...options,
        base: this.#options.env,
        onOutput: () => {
          const { commandId, status } = tabOf();
          if (commandId === null) this.#schedule(status === "running" ? pace.busy : pace.soon);
        },
        onEnded: (code) => {
          const tab = tabOf();
          this.#record({ operation: "terminal.end", outcome: "done", reason: this.#endings.has(session) ? "stopped" : "exited" });
          if (tab.session === session && !tab.isEnding && space.tabs.includes(tab)) void this.#settle(space, tab, code);
        },
      });
      this.#sessions.set(session, space.discussionId);
      this.#record({ operation: "terminal.start", outcome: "done" });
      this.#writeLedger();
      this.#schedule(pace.soon);
      return session;
    } catch {
      this.#dropIfEmpty(space);
      this.#record({ operation: "terminal.start", outcome: "failed", reason: "spawn-failed" });
      return undefined;
    }
  }

  /** A shell or a command has ended by itself. */
  async #settle(space: Space, tab: Tab, code: number) {
    if (tab.commandId === null) {
      if (code === 0 || tab.session.hasInput) return void this.#remove(space, tab, closing);
      // It never came up, and what it printed says why.
      Object.assign(tab, { status: "failed", code, programs: [] });
      tab.session.note(bad(`The shell ended with code ${code}`));
      this.#publish();
      return void this.#end(tab.session, closing);
    }
    let left = await this.#leftBy(tab.session);
    if (left.length > 0) {
      // Its last helpers end a moment after it.
      await new Promise((resolve) => setTimeout(resolve, pace.soon));
      left = await this.#leftBy(tab.session);
    }
    // Stopped or replaced meanwhile.
    if (tab.isEnding || tab.status !== "running" || !space.tabs.includes(tab)) return;
    if (left.length === 0) return this.#finish(tab, code);
    tab.endedWith = code;
    tab.session.note(dim(`The command has ended${code === 0 ? "" : ` with code ${code}`}, and ${unique(left.map(({ name }) => name)).join(", ")} still runs`));
    this.#publish();
    this.#schedule(pace.steady);
  }

  #finish(tab: Tab, code: number) {
    Object.assign(tab, { status: code === 0 ? "passed" : "failed", code });
    if (tab.endedWith === undefined) tab.session.note(code === 0 ? dim("Finished") : bad(`Failed with code ${code}`));
    tab.endedWith = undefined;
    this.#publish();
    void this.#end(tab.session, closing);
  }

  async #leftBy(session: Session) {
    const rows = await listProcesses();
    if (!rows) return [];
    session.known = ownedBy(this.#knownOf(session, rows), session.keeper, rows, await listDetached(session.keeper, [session.mark], session.startedAt, rows));
    return session.known.filter(({ pid }) => pid !== session.keeper);
  }

  /** Resolves to the names of what could not be ended. The command counts as running then. */
  async #stopRun(tab: Tab, note: string | null): Promise<string[]> {
    tab.isEnding = true;
    this.#publish();
    const left = await this.#end(tab.session, interrupting);
    tab.isEnding = false;
    if (left.length === 0) {
      Object.assign(tab, { status: "stopped", endedWith: undefined });
      if (note !== null) tab.session.note(note);
    } else if (tab.session.hasEnded) tab.endedWith ??= 1;
    this.#publish();
    return left;
  }

  // Ports

  /** The port for a start, or what has to be answered first. */
  async #choosePort({ name, port }: SavedCommand, kept: number | null, answer: PortAnswer | null): Promise<{ port: number | null; note: string | null } | Extract<RunResult, { status: "port-in-use" | "unavailable" }>> {
    if (!port) return { port: null, note: null };
    if (!port.passes) return { port: port.number, note: null };
    if (port.mode === "free" && kept === null) return { port: await this.#freePort(), note: null };
    const wanted = kept ?? port.number;
    const holder = await this.#holderOf(wanted);
    if (!holder) return { port: wanted, note: null };
    if (answer?.type === "free" || port.mode === "free" || port.busy === "free") return { port: await this.#freePort(), note: `Port ${wanted} is in use, so this one is free instead.` };
    const ask = ({ stop: _stop, ...shown }: Holder, problem: string | null) => ({ status: "port-in-use" as const, port: wanted, holder: shown, problem });
    if (!answer) return ask(holder, null);
    if (answer.holderId !== holder.id) return ask(holder, `Port ${wanted} is used by another program now. Nothing was stopped.`);
    const isStopped = await holder.stop();
    const next = await this.#holderOf(wanted);
    if (!next) return { port: wanted, note: `Stopped ${holder.name}, which used port ${wanted}.` };
    return ask(next, isStopped ? `${holder.name} was stopped, and now ${next.name} uses port ${wanted}. “${name}” was not started.` : `${holder.name} could not be stopped, so “${name}” was not started.`);
  }

  async #freePort() {
    const used = new Set([...this.#spaces.values()].flatMap(({ tabs }) => tabs.filter(({ status }) => status === "running").map(({ port }) => port)));
    for (;;) {
      const port = await freePort();
      // The system only knows about this address, and a program can use the port on all others.
      if (!used.has(port) && !((await listenersOn(port))?.length ?? 0)) return port;
    }
  }

  async #holderOf(port: number): Promise<Holder | undefined> {
    const holder = await this.#lookUpHolder(port);
    if (!holder || this.#endings.size === 0) return holder;
    // It can be a program that is ending already.
    await Promise.all(this.#endings.values());
    return this.#lookUpHolder(port);
  }

  async #lookUpHolder(port: number): Promise<Holder | undefined> {
    const listeners = (await listenersOn(port)) ?? [];
    const all = listeners.length > 0 ? ((await listProcesses()) ?? []) : [];
    const programs = all.filter(({ pid }) => listeners.includes(pid));
    const runs = [...this.#spaces.values()].flatMap((space) => space.tabs.map((tab) => ({ space, tab })));
    const placeOf = ({ title, repositoryName }: Space) => `In “${title}” · ${repositoryName}`;
    const isOurs = true;

    const heldBy = programs.length > 0 && runs.find(({ tab: { session } }) => ownedBy(this.#knownOf(session, all), session.keeper, all).some((row) => programs.includes(row)));
    // One that has just started does not listen yet.
    const claimedBy = programs.length === 0 && runs.find(({ tab }) => tab.port === port && tab.status === "running");
    const found = heldBy || claimedBy;
    if (found && found.tab.commandId !== null) {
      const { space, tab } = found;
      return { id: `${tab.id}:${tab.session.mark}`, name: tab.name, place: placeOf(space), isOurs, stop: async () => (await this.#stopRun(tab, dim("Stopped, because its port was needed"))).length === 0 };
    }
    if (programs.length > 0) {
      const names = unique(programs.map(({ name }) => name)).join(", ");
      const id = programs.map(({ pid, started }) => `${pid}@${started}`).join(" ");
      if (found) {
        const groups = new Set(programs.map(({ group }) => group));
        const job = ownedBy(this.#knownOf(found.tab.session, all), found.tab.session.keeper, all).filter(({ group }) => groups.has(group));
        return { id, name: names, place: placeOf(found.space), isOurs, stop: async () => (await endPrograms(job, interrupting))?.length === 0 };
      }
      const kin = kinshipOf(programs, all);
      const place = kin === "self" ? "Part of Octave itself" : `${kin === "child" ? "Started by an agent in Octave" : "Not started by Octave"} · PID ${programs.map(({ pid }) => pid).join(", ")}`;
      return { id, name: names, place, isOurs: false, stop: async () => kin !== "self" && (await endPrograms(programs, [{ signal: "SIGTERM", wait: 3000 }, { signal: "SIGKILL", wait: 1500 }]))?.length === 0 };
    }
    if (listeners.length === 0 && !(await isTaken(port))) return undefined;
    return { id: "unknown", name: "Another program", place: "Octave cannot see which one it is", isOurs: false, stop: () => Promise.resolve(false) };
  }

  // What runs

  #schedule(wait: number) {
    const due = Date.now() + wait;
    if (this.#isClosed || due >= this.#due) return;
    clearTimeout(this.#timer);
    this.#due = due;
    this.#timer = setTimeout(() => {
      this.#due = Infinity;
      void this.#check(false);
    }, wait);
  }

  /** With the first process of the terminal, which is known by its parent until it was seen once. */
  #knownOf({ known, keeper, isGone }: Session, rows: readonly ProcessRow[]) {
    return isGone ? known : [...known, ...rows.filter(({ pid, parent }) => pid === keeper && parent === process.pid)];
  }

  /** `isFinal`: a program counts at once, because somebody waits for the answer. */
  async #check(isFinal: boolean) {
    if (this.#sessions.size === 0) return;
    // A busy computer can take too long. For the answer to a question, it is worth a second try.
    const rows = (await listProcesses()) ?? (isFinal ? await listProcesses() : undefined);
    if (!rows) return this.#schedule(pace.steady);
    let next = Infinity;
    for (const session of this.#sessions.keys()) session.known = ownedBy(this.#knownOf(session, rows), session.keeper, rows);
    for (const { tabs } of this.#spaces.values()) {
      for (const tab of tabs) {
        const { session } = tab;
        if (tab.commandId !== null) {
          if (tab.status === "running") next = Math.min(next, pace.steady);
          if (tab.endedWith !== undefined && !tab.isEnding && !session.known.some(({ pid }) => pid !== session.keeper)) this.#finish(tab, tab.endedWith);
          continue;
        }
        if (session.hasEnded || tab.status === "failed") continue;
        const shell = session.known.find(({ parent }) => parent === session.keeper);
        const programs = shell ? programsOf(shell.pid, basename(this.#shell.file), session.known) : [];
        const isConfirmed = isFinal || tab.status === "running" || programs.some(({ pid }) => tab.seen.has(pid));
        tab.seen = new Set(programs.map(({ pid }) => pid));
        if (programs.length === 0) Object.assign(tab, { status: "idle", programs: [] });
        else if (isConfirmed) Object.assign(tab, { status: "running", programs: programs.map(({ name }) => name) });
        if (programs.length > 0) next = Math.min(next, isConfirmed ? pace.steady : pace.soon);
      }
    }
    this.#writeLedger();
    this.#publish();
    if (next < Infinity) this.#schedule(next);
  }

  #writeLedger() {
    this.#ledger.write([...this.#sessions.keys()]);
  }

  #publish() {
    if (this.#isPublishing) return;
    this.#isPublishing = true;
    setImmediate(() => {
      this.#isPublishing = false;
      const spaces = this.#state();
      const text = JSON.stringify(spaces);
      if (text === this.#published) return;
      this.#published = text;
      for (const send of this.#followers.values()) send({ type: "state", spaces });
    });
  }

  #state(): TerminalSpace[] {
    return [...this.#spaces.values()]
      .filter(({ tabs }) => tabs.length > 0)
      .map(({ discussionId, repositoryId, repositoryName, tabs }) => ({
        discussionId,
        repositoryId,
        repositoryName,
        tabs: tabs.map(({ id, commandId, name, command, status, code, programs, port, isEnding }) => ({ id, commandId, name, command, status, code, programs: unique(programs), port, isEnding })),
      }));
  }

  #find(tabId: string) {
    for (const space of this.#spaces.values()) {
      const tab = space.tabs.find(({ id }) => id === tabId);
      if (tab) return { space, tab };
    }
    return undefined;
  }

  #runsOf(repository: string, commandId: string) {
    return [...this.#spaces.values()].filter((space) => space.repository === repository).flatMap((space) => space.tabs.filter((tab) => tab.commandId === commandId).map((tab) => ({ space, tab })));
  }

  #shownBy(viewId: string) {
    return this.#withScreen().find(({ view }) => view?.id === viewId);
  }

  /** Also a command that has ended, which can still be read. */
  #withScreen() {
    return [...this.#spaces.values()].flatMap(({ tabs }) => tabs.map(({ session }) => session));
  }

  /** The folder of a repository never changes, and looking at a checkout takes a moment. */
  async #repositoryOf(place: TerminalPlace) {
    const known = this.#repositories.get(place.repositoryId) ?? (await this.#options.resolve(place)).repository?.path;
    if (known !== undefined) this.#repositories.set(place.repositoryId, known);
    return known;
  }

  #record(event: TerminalRecord) {
    this.#options.record?.(event);
  }
}

const folderIn = ({ checkout, repository }: ReadyPlace) => checkout?.path ?? repository.path;

/** Whether a program is Octave itself, was started by it, or has nothing to do with it. */
function kinshipOf(programs: readonly ProcessRow[], all: readonly ProcessRow[]): "self" | "child" | "none" {
  const byId = new Map(all.map((row) => [row.pid, row]));
  const lineOf = (pid: number) => {
    const line: number[] = [];
    for (let at = byId.get(pid); at && !line.includes(at.pid); at = byId.get(at.parent)) line.push(at.pid);
    return line;
  };
  const above = lineOf(process.pid);
  const app = process.execPath.split("/Contents/")[0]!;
  const isPart = ({ pid, path }: ProcessRow) => above.includes(pid) || (lineOf(pid).includes(process.pid) && path.startsWith(`${app}/Contents/`));
  if (programs.some(isPart)) return "self";
  return programs.some(({ pid }) => lineOf(pid).includes(process.pid)) ? "child" : "none";
}
