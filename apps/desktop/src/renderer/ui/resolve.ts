export interface Shortcut {
  key: string;
  mod?: boolean;
  shift?: boolean;
}

export interface Binding extends Shortcut {
  run: () => void;
  disabled?: boolean;
  repeat?: boolean;
  editing?: boolean;
}

export interface Layer {
  name: string;
  bindings: readonly Binding[];
  /** Absent on transparent layers. An empty list blocks every parent shortcut. */
  allow?: readonly Shortcut[];
}

export function chord({ key, mod, shift }: Shortcut) {
  return (mod ? "Mod+" : "") + (shift ? "Shift+" : "") + key.toLowerCase();
}

export function checkBindings(layer: Layer) {
  const seen = new Set<string>();
  for (const binding of layer.bindings) {
    const id = chord(binding);
    if (seen.has(id)) throw new Error(`Duplicate shortcut ${id} in ${layer.name}`);
    seen.add(id);
  }
}

/** Innermost first. A disabled or ineligible match still owns its chord. */
export function resolve(layers: readonly Layer[], press: Shortcut & { repeat: boolean; editing: boolean }) {
  const id = chord(press);
  for (const layer of layers) {
    const binding = layer.bindings.find(candidate => chord(candidate) === id);
    if (binding) {
      if (press.editing && !binding.editing) return { layer, reason: "editing" } as const;
      if (binding.disabled) return { layer, reason: "disabled" } as const;
      if (press.repeat && !binding.repeat) return { layer, reason: "repeat" } as const;
      return { layer, reason: "matched", binding } as const;
    }
    if (layer.allow && !layer.allow.some(candidate => chord(candidate) === id)) return { layer, reason: "blocked" } as const;
  }
  return { reason: "unmatched" } as const;
}

interface KeyEvent {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing: boolean;
  defaultPrevented: boolean;
  repeat: boolean;
  keyCode?: number;
}

export function readPress(event: KeyEvent, mac: boolean) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey || (mac ? event.ctrlKey : event.metaKey)) return;
  return { key: event.key, mod: mac ? event.metaKey : event.ctrlKey, shift: event.shiftKey, repeat: event.repeat };
}
