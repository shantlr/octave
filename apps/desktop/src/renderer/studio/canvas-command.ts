/** The part of a keyboard event that decides. */
interface Key {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing: boolean;
  defaultPrevented: boolean;
  repeat: boolean;
}

export type CanvasCommand = "toggle" | "fit" | "in" | "out";

/** Which command a key stands for. Keys with a modifier belong to the system or to Octave. */
export function canvasCommand({ key, metaKey, ctrlKey, altKey, shiftKey, isComposing, defaultPrevented, repeat }: Key): CanvasCommand | undefined {
  if (metaKey || ctrlKey || altKey || isComposing || defaultPrevented) return undefined;
  // Shift is part of a plus on many keyboards, and Caps Lock makes a large V.
  if (key === "+" || key === "=") return "in";
  if (key === "-") return "out";
  if (shiftKey || repeat) return undefined;
  return key === "0" ? "fit" : key.toLowerCase() === "v" ? "toggle" : undefined;
}
