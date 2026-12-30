import type { RefObject } from "react";
import { Icon } from "../controls.tsx";
import { ariaKeys, label } from "../shortcuts.ts";
import { useShortcuts } from "../ui/keys.ts";
import type { Shortcut } from "../ui/resolve.ts";

interface PaneButtonProps {
  name: string;
  description?: string;
  shortcut?: Shortcut;
  icon: "brief" | "studio" | "knowledge" | "changes";
  isOpen: boolean;
  /** The main one of the header stands out, open or not. */
  main?: boolean;
  disabled?: boolean;
  editing?: boolean;
  editingIn?: RefObject<HTMLElement | null>;
  /** The approved mockup returns the focus to the button of the brief. */
  "data-scope"?: boolean | undefined;
  onToggle: (source: "shortcut" | "button") => void;
}

/** Only mounted, enabled actions handle their displayed key. */
export function PaneButton({ name, description, shortcut, icon, isOpen, main = false, disabled = false, editing = false, editingIn, onToggle, ...rest }: PaneButtonProps) {
  const binding = shortcut && { ...shortcut, disabled, run: () => onToggle("shortcut") };
  useShortcuts("workspace", binding ? [{ ...binding, editing }] : []);
  useShortcuts(editingIn ?? "workspace", binding && editingIn ? [{ ...binding, editing: true }] : []);
  const badge = shortcut && label(shortcut);
  return (
    <button type="button" className={`${main ? "primary" : "outline"} header-action pane-button`} aria-label={name} data-tip={badge ? `${name} ${badge}` : name} aria-pressed={isOpen} aria-description={description} aria-keyshortcuts={shortcut && ariaKeys(shortcut)} disabled={disabled} onClick={() => onToggle("button")} {...rest}>
      <Icon name={icon} />
      <span>{name}</span>
      {badge && <kbd aria-hidden>{badge}</kbd>}
    </button>
  );
}
