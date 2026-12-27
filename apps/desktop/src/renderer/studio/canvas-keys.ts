import { useEffect, useEffectEvent } from "react";
import { canvasCommand, type CanvasCommand } from "./canvas-command.ts";

/** Listens for as long as its screen is open. `run` says whether it had a use for the command. */
export const useCanvasKeys = (run: (command: CanvasCommand) => boolean) => useStudioKeys(canvasCommand, run);

/** For keys without a modifier, which belong to whatever someone types in first. */
export function useStudioKeys<Command>(read: (event: KeyboardEvent) => Command | undefined, run: (command: Command) => boolean) {
  const press = useEffectEvent((event: KeyboardEvent) => {
    const command = read(event);
    if (!command) return;
    if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]")) return;
    // A key that is meant for a preview can still arrive here, with the body as its target.
    if (document.activeElement instanceof HTMLIFrameElement) return;
    if (document.querySelector("dialog[open]:not(.studio-shell), :popover-open")) return;
    if (run(command)) event.preventDefault();
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => press(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);
}
