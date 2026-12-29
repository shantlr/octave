/** The terminals of discussions and implementations, and opening a checkout in another app. The page never names a path or a program to start. */

export const terminalChannels = { command: "octave:terminal", event: "octave:terminal-event" } as const;

export const terminalWidths = { min: 300, max: 1100, initial: 500 };

export const destinationIds = ["finder", "terminal-app", "vscode", "cursor", "windsurf", "zed", "sublime-text", "intellij-idea", "webstorm", "android-studio", "xcode"] as const;
export type DestinationId = (typeof destinationIds)[number];
export interface Destination {
  id: DestinationId;
  name: string;
}

export interface TerminalSize {
  cols: number;
  rows: number;
}

/** The port of a command that starts a server. */
export interface TerminalPort {
  /** The default one. */
  number: number;
  /** Whether the command gets the port in a variable. Without that, Octave only knows the port, and can neither check nor change it. */
  passes: boolean;
  variable: string;
  /** `free`: another one each time. */
  mode: "default" | "free";
  /** When the default port is in use. */
  busy: "ask" | "free";
}

export interface TerminalVariable {
  name: string;
  value: string;
}

export interface CommandDraft {
  name: string;
  command: string;
  port: TerminalPort | null;
  env: TerminalVariable[];
}

/** Belongs to a repository, so every discussion and implementation of it has the same ones. */
export interface SavedCommand extends CommandDraft {
  id: string;
}

/** Without the variables, whose values can be secrets. Only the editor asks for those. */
export type CommandSummary = Omit<SavedCommand, "env">;

/** `running` also covers a command that has ended while something that it started has not. */
export type TabStatus = "idle" | "running" | "passed" | "failed" | "stopped";

/** A shell, or the last run of a saved command. */
export interface TerminalTab {
  id: string;
  /** `null` for a shell. */
  commandId: string | null;
  name: string;
  /** What was run. `null` for a shell. */
  command: string | null;
  status: TabStatus;
  code: number | null;
  /** What runs in a shell, such as `node`. Empty while it waits for a command. */
  programs: string[];
  port: number | null;
  /** It was told to end, and is not gone yet. */
  isEnding: boolean;
}

/** What is open for one repository of a discussion. An implementation has one repository. */
export interface TerminalSpace {
  discussionId: string;
  repositoryId: string;
  repositoryName: string;
  tabs: TerminalTab[];
}

export interface TerminalPlace {
  discussionId: string;
  repositoryId: string;
}

/** What uses a port. `id` changes when something else uses it, so an answer never stops another program. */
export interface PortHolder {
  id: string;
  name: string;
  place: string;
  /** A command that Octave runs in a terminal. */
  isOurs: boolean;
}

export type PortAnswer = { type: "stop"; holderId: string } | { type: "free" };

export type RunResult =
  /** Also when it ran already, and is only shown. */
  | { status: "started"; tabId: string }
  /** Nothing was stopped or started. `problem` says why the last answer did not work. */
  | { status: "port-in-use"; port: number; holder: PortHolder; problem: string | null }
  /** The person has removed it from the line before it started. */
  | { status: "removed" }
  | { status: "unavailable"; message: string };

export type StartShellResult = { status: "started" } | { status: "unavailable"; message: string };
export type CloseTabResult = { status: "closed" } | { status: "in-use"; programs: string[] };
export type SaveCommandResult = { status: "saved"; id: string } | { status: "rejected"; message: string };

/** From the `package.json` of the checkout. `file` is `null` without one. */
export interface ScriptSuggestions {
  file: string | null;
  scripts: { name: string; /** With the package manager of the repository, such as `pnpm dev`. */ command: string; does: string }[];
}

export type TerminalCommand =
  /** What is open anywhere. From then on, each change arrives as an event. */
  | { type: "terminal.state" }
  /** For the tooltip of the pane. */
  | ({ type: "terminal.folder" } & TerminalPlace)
  /** The page gives the ID, so what is typed before the shell is there still reaches it. */
  | ({ type: "terminal.start-shell"; tabId: string; viewId: string } & TerminalPlace & TerminalSize)
  | ({ type: "terminal.run"; commandId: string; answer: PortAnswer | null } & TerminalPlace & TerminalSize)
  /** On the port that it has. */
  | { type: "terminal.restart"; tabId: string; answer: PortAnswer | null }
  | { type: "terminal.stop"; tabId: string }
  /** Without `isConfirmed`, a tab in which something runs stays. */
  | { type: "terminal.close"; tabId: string; isConfirmed: boolean }
  | ({ type: "terminal.order"; tabIds: string[] } & TerminalPlace)
  | ({ type: "terminal.show"; tabId: string; viewId: string } & TerminalSize)
  | { type: "terminal.input"; viewId: string; data: string }
  | ({ type: "terminal.resize"; viewId: string } & TerminalSize)
  /** How many characters the view has drawn, so a fast program waits for a slow page. */
  | { type: "terminal.drawn"; viewId: string; count: number }
  /** Whether the window can be seen. Without it, output is not sent, and the screen is drawn again afterwards. */
  | { type: "terminal.visible"; viewId: string; isVisible: boolean }
  /** Takes the view away. Everything goes on. */
  | { type: "terminal.hide"; viewId: string }
  | ({ type: "terminal.commands" } & TerminalPlace)
  | ({ type: "terminal.saved-command"; commandId: string } & TerminalPlace)
  | ({ type: "terminal.save-command"; commandId: string | null; draft: CommandDraft } & TerminalPlace)
  | ({ type: "terminal.delete-command"; commandId: string } & TerminalPlace)
  | ({ type: "terminal.scripts" } & TerminalPlace)
  | { type: "open-in.list" }
  | { type: "open-in.launch"; discussionId: string; destination: DestinationId };

export type LaunchResult = { status: "opened" } | { status: "unavailable" | "not-installed" | "failed"; message: string };

export interface TerminalResults {
  "terminal.state": TerminalSpace[];
  "terminal.folder": { path: string; branch: string | null } | null;
  "terminal.start-shell": StartShellResult;
  "terminal.run": RunResult;
  "terminal.restart": RunResult;
  "terminal.stop": null;
  "terminal.close": CloseTabResult;
  "terminal.order": null;
  "terminal.show": null;
  "terminal.input": null;
  "terminal.resize": null;
  "terminal.drawn": null;
  "terminal.visible": null;
  "terminal.hide": null;
  "terminal.commands": CommandSummary[];
  "terminal.saved-command": SavedCommand | null;
  "terminal.save-command": SaveCommandResult;
  "terminal.delete-command": null;
  "terminal.scripts": ScriptSuggestions;
  "open-in.list": Destination[];
  "open-in.launch": LaunchResult;
}

/** `screen` replaces everything that the view has drawn. */
export type TerminalEvent = { type: "state"; spaces: TerminalSpace[] } | { type: "screen" | "output"; viewId: string; data: string };

export interface TerminalBridge {
  getState: () => Promise<TerminalSpace[]>;
  getFolder: (place: TerminalPlace) => Promise<TerminalResults["terminal.folder"]>;
  startShell: (place: TerminalPlace, tabId: string, viewId: string, size: TerminalSize) => Promise<StartShellResult>;
  run: (place: TerminalPlace, commandId: string, size: TerminalSize, answer: PortAnswer | null) => Promise<RunResult>;
  restart: (tabId: string, answer: PortAnswer | null) => Promise<RunResult>;
  stop: (tabId: string) => Promise<null>;
  close: (tabId: string, isConfirmed: boolean) => Promise<CloseTabResult>;
  order: (place: TerminalPlace, tabIds: string[]) => Promise<null>;
  show: (tabId: string, viewId: string, size: TerminalSize) => Promise<null>;
  input: (viewId: string, data: string) => Promise<null>;
  resize: (viewId: string, size: TerminalSize) => Promise<null>;
  reportDrawn: (viewId: string, count: number) => Promise<null>;
  setVisible: (viewId: string, isVisible: boolean) => Promise<null>;
  hide: (viewId: string) => Promise<null>;
  listCommands: (place: TerminalPlace) => Promise<CommandSummary[]>;
  getCommand: (place: TerminalPlace, commandId: string) => Promise<SavedCommand | null>;
  saveCommand: (place: TerminalPlace, commandId: string | null, draft: CommandDraft) => Promise<SaveCommandResult>;
  deleteCommand: (place: TerminalPlace, commandId: string) => Promise<null>;
  getScripts: (place: TerminalPlace) => Promise<ScriptSuggestions>;
  listDestinations: () => Promise<Destination[]>;
  openIn: (discussionId: string, destination: DestinationId) => Promise<LaunchResult>;
  onEvent: (listener: (event: TerminalEvent) => void) => () => void;
}

/** Where the terminal of a discussion or an implementation works. The core answers this, and never a page. */
export interface TerminalPlaceQuestion {
  type: "terminal.place";
  discussionId: string;
  repositoryId: string;
}
export type TerminalPlaceAnswer =
  | {
      status: "ready";
      title: string;
      repository: { name: string; /** The person's own folder. Saved commands belong to it. */ path: string };
      /** The checkout of an implementation. `null` when the work is in the person's own folder. */
      checkout: { path: string; branch: string; commonDir: string } | null;
    }
  /** `code` can be logged. `message` tells the person what to do. */
  | { status: "unavailable"; code: string; message: string; title?: string; repository?: { name: string; path: string } };

export const defaultVariable = "PORT";
const variableName = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const isPort = (value: number) => Number.isInteger(value) && value > 0 && value < 65536;

/** What has to change before a command can be saved. */
export function commandProblem({ name, command, port, env }: CommandDraft): string | undefined {
  if (!name.trim()) return "Give the command a name.";
  if (!command.trim()) return "Write the command to run.";
  if (/[\0\r\n]/.test(command)) return "Write the command in one line.";
  if (port && !isPort(port.number)) return "Choose a port from 1 to 65535.";
  const wrong = env.find((one) => !variableName.test(one.name));
  if (wrong) return wrong.name ? `“${wrong.name}” is not a valid variable name.` : "Every variable needs a name.";
  if (env.some(({ value }) => value.includes("\0"))) return "A variable has a character that cannot be used.";
  const names = env.map((one) => one.name);
  const twice = names.find((one, index) => names.indexOf(one) !== index);
  if (twice) return `${twice} is there twice.`;
  if (!port?.passes) return undefined;
  if (!variableName.test(port.variable)) return `“${port.variable}” is not a valid variable name.`;
  if (names.includes(port.variable)) return `Octave already sets ${port.variable} to the port. Remove it from the list, or use another name for the port.`;
  return undefined;
}

/** The command as it runs, for people. Only the names of the variables, because a value can be a secret and the output stays. */
export function describeRun({ command, port, env }: Pick<CommandDraft, "command" | "port" | "env">, number: number | string | null) {
  return [...env.map(({ name }) => `${name}=…`), ...(port?.passes && number !== null ? [`${port.variable}=${number}`] : []), command].join(" ");
}

export class InvalidTerminalCommandError extends Error {
  override name = "InvalidTerminalCommandError";
}

/** A paste is sent in parts of this size. */
export const maxInput = 64 * 1024;
const maxText = 32 * 1024;
const maxItems = 500;

/** Picks every field by name, so nothing else that a page sends gets any further. */
export function parseTerminalCommand(input: unknown): TerminalCommand {
  const object = (value: unknown, name: string) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid(name);
    return value as Record<string, unknown>;
  };
  const fields = object(input, "command");
  const text = (value: unknown, name: string, max: number, min = 0) => {
    if (typeof value !== "string" || value.length < min || value.length > max) throw invalid(name);
    return value;
  };
  const id = (name: string) => text(fields[name], name, 200, 1);
  const count = (value: unknown, name: string, min: number, max: number) => {
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw invalid(name);
    return value;
  };
  const flag = (value: unknown, name: string) => {
    if (typeof value !== "boolean") throw invalid(name);
    return value;
  };
  const list = <Item>(value: unknown, name: string, parse: (item: unknown) => Item) => {
    if (!Array.isArray(value) || value.length > maxItems) throw invalid(name);
    return value.map(parse);
  };
  const size = () => ({ cols: count(fields["cols"], "cols", 2, 1000), rows: count(fields["rows"], "rows", 1, 1000) });
  const place = () => ({ discussionId: id("discussionId"), repositoryId: id("repositoryId") });
  const answer = (): PortAnswer | null => {
    if (fields["answer"] === null) return null;
    const { type, holderId } = object(fields["answer"], "answer");
    if (type === "free") return { type };
    if (type === "stop") return { type, holderId: text(holderId, "answer", maxText, 1) };
    throw invalid("answer");
  };
  const port = (value: unknown): TerminalPort | null => {
    if (value === null) return null;
    const { number, passes, variable, mode, busy } = object(value, "port");
    if ((mode !== "default" && mode !== "free") || (busy !== "ask" && busy !== "free")) throw invalid("port");
    return { number: count(number, "port", 1, 65535), passes: flag(passes, "port"), variable: text(variable, "port", 200), mode, busy };
  };
  const draft = (): CommandDraft => {
    const { name, command, port: chosen, env } = object(fields["draft"], "draft");
    return {
      name: text(name, "name", 200),
      command: text(command, "command", maxText),
      port: port(chosen),
      env: list(env, "variables", (item) => {
        const { name: variable, value } = object(item, "variables");
        return { name: text(variable, "variables", 200), value: text(value, "variables", maxText) };
      }),
    };
  };

  const type = fields["type"] as TerminalCommand["type"];
  switch (type) {
    case "terminal.state":
    case "open-in.list":
      return { type };
    case "terminal.folder":
    case "terminal.commands":
    case "terminal.scripts":
      return { type, ...place() };
    case "terminal.start-shell":
      return { type, tabId: id("tabId"), viewId: id("viewId"), ...place(), ...size() };
    case "terminal.run":
      return { type, commandId: id("commandId"), answer: answer(), ...place(), ...size() };
    case "terminal.restart":
      return { type, tabId: id("tabId"), answer: answer() };
    case "terminal.stop":
      return { type, tabId: id("tabId") };
    case "terminal.close":
      return { type, tabId: id("tabId"), isConfirmed: flag(fields["isConfirmed"], "isConfirmed") };
    case "terminal.order":
      return { type, ...place(), tabIds: list(fields["tabIds"], "tabIds", (item) => text(item, "tabIds", 200, 1)) };
    case "terminal.show":
      return { type, tabId: id("tabId"), viewId: id("viewId"), ...size() };
    case "terminal.input":
      return { type, viewId: id("viewId"), data: text(fields["data"], "data", maxInput) };
    case "terminal.resize":
      return { type, viewId: id("viewId"), ...size() };
    case "terminal.drawn":
      return { type, viewId: id("viewId"), count: count(fields["count"], "count", 0, Number.MAX_SAFE_INTEGER) };
    case "terminal.visible":
      return { type, viewId: id("viewId"), isVisible: flag(fields["isVisible"], "isVisible") };
    case "terminal.hide":
      return { type, viewId: id("viewId") };
    case "terminal.saved-command":
    case "terminal.delete-command":
      return { type, commandId: id("commandId"), ...place() };
    case "terminal.save-command":
      return { type, commandId: fields["commandId"] === null ? null : id("commandId"), draft: draft(), ...place() };
    case "open-in.launch": {
      const destination = destinationIds.find((known) => known === fields["destination"]);
      if (!destination) throw invalid("destination");
      return { type, discussionId: id("discussionId"), destination };
    }
    default:
      throw invalid("type");
  }
}

/** Names the field and never its value, which can be what a person typed. */
function invalid(field: string) {
  return new InvalidTerminalCommandError(`The ${field} of the terminal command is not valid`);
}
