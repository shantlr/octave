import type { ITerminalAddon } from "@xterm/headless";

export class SerializeAddon implements ITerminalAddon {
  activate(terminal: unknown): void;
  dispose(): void;
  /** The screen with its colors, modes and cursor, as text that draws it again. */
  serialize(options?: { scrollback?: number }): string;
}
