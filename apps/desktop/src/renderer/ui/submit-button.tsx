import { useRef, useState, type RefObject } from "react";
import { ariaKeys, isMac, send } from "../shortcuts.ts";
import { Button, type ButtonProps } from "./button.tsx";
import { useShortcuts } from "./keys.ts";

/** Everything in here submits with the button. A dialog also has buttons outside of its form. */
const placeOf = (button: HTMLElement | null) =>
  button?.closest<HTMLElement>("dialog, [popover]") ?? button?.closest("form") ?? button?.closest<HTMLElement>("aside, main") ?? null;

interface Props extends Omit<ButtonProps, "ref" | "aria-keyshortcuts"> {
  ref?: RefObject<HTMLButtonElement | null> | undefined;
  /** The place, where no dialog, form or pane is the right one, as for a question inside of a sidebar. */
  within?: RefObject<HTMLElement | null>;
  /** Off while another button of the same place has the shortcut. The hint goes with it. */
  shortcut?: boolean;
  /** For the main action of a page or a pane: also while the focus is outside of it, except in a text field. */
  anywhere?: boolean;
}

/** The main button of a dialog, popover, form or pane. Cmd+Enter does exactly what a click on it does, and nothing while it is disabled or waits. */
export function SubmitButton({ ref, within, shortcut = true, anywhere = false, className = "primary", disabled = false, children, ...props }: Props) {
  const local = useRef<HTMLButtonElement>(null);
  const button = ref ?? local;
  // Looked up with every key, so it is always the place where the button is now.
  const [nearest] = useState(() => ({ get current() { return placeOf(button.current); } }));
  const place = within ?? nearest;
  const submit = { ...send, disabled, run: () => {
    // A click by code also reaches a form that is closing.
    if (!button.current?.closest("[inert]")) button.current?.click();
  } };
  useShortcuts(place, shortcut ? [{ ...submit, editing: true }] : []);
  useShortcuts("workspace", shortcut && anywhere ? [submit] : []);
  return (
    <Button {...props} ref={button} className={`submit ${className}`} disabled={disabled} aria-keyshortcuts={shortcut ? ariaKeys(send) : undefined}>
      {children}
      {shortcut && <kbd aria-hidden>{isMac ? "⌘↵" : "Ctrl+↵"}</kbd>}
    </Button>
  );
}
