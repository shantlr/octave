/** The terminal of an implementation, and opening its checkout in another app. The page never names a path or a program. */

export const terminalChannels = { command: "octave:terminal", event: "octave:terminal-event" } as const;

export const terminalWidths = { min: 300, max: 1100, initial: 560 };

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

export type TerminalCommand =
  /** Shows the terminal of the discussion, and starts its shell the first time. `restart` only works after the shell has ended. */
  | ({ type: "terminal.open"; discussionId: string; viewId: string; restart: boolean } & TerminalSize)
  | { type: "terminal.input"; viewId: string; data: string }
  | ({ type: "terminal.resize"; viewId: string } & TerminalSize)
  /** How many characters the view has drawn, so a fast program waits for a slow page. */
  | { type: "terminal.drawn"; viewId: string; count: number }
  /** Whether the window can be seen. Without it, output is not sent, and the screen is drawn again afterwards. */
  | { type: "terminal.visible"; viewId: string; isVisible: boolean }
  /** Takes the view away. The shell goes on. */
  | { type: "terminal.hide"; viewId: string }
  /** Ends the shell and everything that runs in it. */
  | { type: "terminal.stop"; discussionId: string }
  | { type: "open-in.list" }
  | { type: "open-in.launch"; discussionId: string; destination: DestinationId };

export type OpenTerminalResult =
  /** `notice` says why the checkout is not in order, while the shell that was already there stays usable. */
  | { status: "open"; branch: string; notice: string | null }
  | { status: "unavailable"; message: string; canStop: boolean };

export type LaunchResult = { status: "opened" } | { status: "unavailable" | "not-installed" | "failed"; message: string };

export interface TerminalResults {
  "terminal.open": OpenTerminalResult;
  "terminal.input": null;
  "terminal.resize": null;
  "terminal.drawn": null;
  "terminal.visible": null;
  "terminal.hide": null;
  "terminal.stop": null;
  "open-in.list": Destination[];
  "open-in.launch": LaunchResult;
}

export interface TerminalExit {
  /** `stopped` when Octave ended it. */
  reason: "exited" | "stopped";
  code: number;
}

/** Only the view that shows the terminal gets these. `screen` replaces everything that it has drawn. */
export type TerminalEvent = { viewId: string } & ({ type: "screen" | "output"; data: string } | { type: "ended"; exit: TerminalExit });

export interface TerminalBridge {
  open: (view: { discussionId: string; viewId: string; restart: boolean } & TerminalSize) => Promise<OpenTerminalResult>;
  input: (viewId: string, data: string) => Promise<null>;
  resize: (viewId: string, size: TerminalSize) => Promise<null>;
  reportDrawn: (viewId: string, count: number) => Promise<null>;
  setVisible: (viewId: string, isVisible: boolean) => Promise<null>;
  hide: (viewId: string) => Promise<null>;
  stop: (discussionId: string) => Promise<null>;
  listDestinations: () => Promise<Destination[]>;
  openIn: (discussionId: string, destination: DestinationId) => Promise<LaunchResult>;
  onEvent: (listener: (event: TerminalEvent) => void) => () => void;
}

export class InvalidTerminalCommandError extends Error {
  override name = "InvalidTerminalCommandError";
}

/** A paste is sent in parts of this size. */
export const maxInput = 64 * 1024;

/** Picks every field by name, so nothing else that a page sends gets any further. */
export function parseTerminalCommand(input: unknown): TerminalCommand {
  if (typeof input !== "object" || input === null) throw invalid("command");
  const fields = input as Record<string, unknown>;
  const id = (name: string) => {
    const value = fields[name];
    if (typeof value !== "string" || value.length === 0 || value.length > 200) throw invalid(name);
    return value;
  };
  const count = (name: string, min: number, max: number) => {
    const value = fields[name];
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw invalid(name);
    return value;
  };
  const size = () => ({ cols: count("cols", 2, 1000), rows: count("rows", 1, 1000) });

  switch (fields["type"]) {
    case "terminal.open":
      if (typeof fields["restart"] !== "boolean") throw invalid("restart");
      return { type: "terminal.open", discussionId: id("discussionId"), viewId: id("viewId"), restart: fields["restart"], ...size() };
    case "terminal.input": {
      const data = fields["data"];
      if (typeof data !== "string" || data.length > maxInput) throw invalid("data");
      return { type: "terminal.input", viewId: id("viewId"), data };
    }
    case "terminal.resize":
      return { type: "terminal.resize", viewId: id("viewId"), ...size() };
    case "terminal.drawn":
      return { type: "terminal.drawn", viewId: id("viewId"), count: count("count", 0, Number.MAX_SAFE_INTEGER) };
    case "terminal.visible":
      if (typeof fields["isVisible"] !== "boolean") throw invalid("isVisible");
      return { type: "terminal.visible", viewId: id("viewId"), isVisible: fields["isVisible"] };
    case "terminal.hide":
      return { type: "terminal.hide", viewId: id("viewId") };
    case "terminal.stop":
      return { type: "terminal.stop", discussionId: id("discussionId") };
    case "open-in.list":
      return { type: "open-in.list" };
    case "open-in.launch": {
      const destination = destinationIds.find((known) => known === fields["destination"]);
      if (!destination) throw invalid("destination");
      return { type: "open-in.launch", discussionId: id("discussionId"), destination };
    }
    default:
      throw invalid("type");
  }
}

/** Names the field and never its value, which can be what a person typed. */
function invalid(field: string) {
  return new InvalidTerminalCommandError(`The ${field} of the terminal command is not valid`);
}
