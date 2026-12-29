import { Icon } from "../controls.tsx";
import { ariaKeys, label } from "../shortcuts.ts";
import { useShortcuts } from "../ui/keys.ts";
import type { Shortcut } from "../ui/resolve.ts";

interface PaneButtonProps {
  name: string;
  description?: string;
  shortcut?: Shortcut;
  icon: "brief" | "studio" | "knowledge" | "code" | "arrow";
  isOpen?: boolean;
  disabled?: boolean;
  editing?: boolean;
  /** The approved mockup returns the focus to the button of the brief. */
  "data-scope"?: boolean | undefined;
  onToggle: () => void;
}

/** Only mounted, enabled actions handle their displayed key. */
export function PaneButton({ name, description, shortcut, icon, isOpen, disabled = false, editing = false, onToggle, ...rest }: PaneButtonProps) {
  useShortcuts("workspace", shortcut ? [{ ...shortcut, disabled, editing, run: onToggle }] : []);
  const badge = shortcut && label(shortcut);
  return (
    <button type="button" className={`${isOpen === undefined ? "primary" : "outline"} header-action pane-button`} aria-label={name} data-tip={badge ? `${name} ${badge}` : name} aria-pressed={isOpen} aria-description={description} aria-keyshortcuts={shortcut && ariaKeys(shortcut)} disabled={disabled} onClick={onToggle} {...rest}>
      <Icon name={icon} />
      <span>{name}</span>
      {badge && <kbd aria-hidden>{badge}</kbd>}
    </button>
  );
}
