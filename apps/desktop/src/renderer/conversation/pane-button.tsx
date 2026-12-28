import { ariaKeys, label } from "../shortcuts.ts";
import { useShortcuts } from "../ui/keys.ts";
import type { Shortcut } from "../ui/resolve.ts";

interface PaneButtonProps {
  name: string;
  description?: string;
  shortcut: Shortcut;
  isOpen: boolean;
  disabled?: boolean;
  /** The approved mockup returns the focus to the button of the brief. */
  "data-scope"?: boolean;
  onToggle: () => void;
}

/** Shows or hides a pane beside an implementation. The key that it shows works exactly as long as it is there and enabled. */
export function PaneButton({ name, description, shortcut, isOpen, disabled = false, onToggle, ...rest }: PaneButtonProps) {
  useShortcuts("workspace", [{ ...shortcut, disabled, run: onToggle }]);
  return (
    <button type="button" className="outline pane-button" aria-pressed={isOpen} aria-description={description} aria-keyshortcuts={ariaKeys(shortcut)} disabled={disabled} onClick={onToggle} {...rest}>
      {name} <kbd aria-hidden>{label(shortcut)}</kbd>
    </button>
  );
}
