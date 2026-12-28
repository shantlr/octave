import { useShortcuts } from "../ui/keys.ts";
import { canvasBindings, type CanvasCommand } from "./canvas-command.ts";

export function useCanvasKeys(run: (command: CanvasCommand) => void) {
  useShortcuts("workspace", canvasBindings(run));
}
