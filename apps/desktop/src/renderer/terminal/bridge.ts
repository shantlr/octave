import type { TerminalBridge } from "@octave/contracts/terminal";

declare global {
  interface Window {
    octaveTerminal: TerminalBridge;
  }
}
