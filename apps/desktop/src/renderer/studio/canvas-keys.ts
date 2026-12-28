import { createContext, useContext, type RefObject } from "react";
import { useShortcuts } from "../ui/keys.ts";
import type { Binding } from "../ui/resolve.ts";
import { canvasBindings, type CanvasCommand } from "./canvas-command.ts";

// Studio commands remain available from the workspace when the pane is docked.
export const StudioScope = createContext<"workspace" | RefObject<HTMLDialogElement | null>>("workspace");

export function useStudioKeys(bindings: Binding[]) {
  useShortcuts(useContext(StudioScope), bindings);
}

export function useCanvasKeys(run: (command: CanvasCommand) => void) {
  useStudioKeys(canvasBindings(run));
}
