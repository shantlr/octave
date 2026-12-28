import { useShortcuts } from "../ui/keys.ts";

interface TerminalShortcuts {
  onTerminal: () => void;
  onOpenIn: () => void;
  /** Without an implementation, both letters do nothing. */
  isEnabled: boolean;
}

/** T shows or hides the terminal, and O opens the list of apps. */
export function useTerminalShortcuts({ onTerminal, onOpenIn, isEnabled }: TerminalShortcuts) {
  useShortcuts("workspace", [
    { key: "t", disabled: !isEnabled, run: onTerminal },
    { key: "o", disabled: !isEnabled, run: onOpenIn },
  ]);
}
