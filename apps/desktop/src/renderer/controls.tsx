import { ariaKeys, pickerKeys, pickerPressed } from "./shortcuts.ts";
import { Icon } from "./ui/icon.tsx";
import { Popover } from "./ui/popover.tsx";
import { useShortcuts } from "./ui/keys.ts";
import type { Binding, Shortcut } from "./ui/resolve.ts";
import type { Project } from "@octave/contracts";
import { createContext, memo, useContext, useEffectEvent, useId, useLayoutEffect, useRef, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";

export { Icon };

interface CheckboxProps extends Pick<React.ComponentProps<"input">, "checked" | "onChange" | "disabled" | "required" | "title"> {
  label?: string;
  indeterminate?: boolean;
}

export function Checkbox({ label, indeterminate = false, ...props }: CheckboxProps) {
  return (
    <span className="round-checkbox">
      <input type="checkbox" aria-label={label} {...props} ref={box => { if (box) box.indeterminate = indeterminate; }} />
      <Icon name={indeterminate ? "minus" : "check"} />
    </span>
  );
}

export function Tile({ name, color }: Pick<Project, "name" | "color">) {
  return (
    <span className="tile" style={{ "--tile": color } as CSSProperties} aria-hidden>
      {[...name.trim()][0]?.toUpperCase()}
    </span>
  );
}

/**
 * Opens under its button. The browser closes it on Escape, on a click elsewhere and when another one opens.
 * Each of the `shortcuts` clicks the item with the same `aria-keyshortcuts`, while the focus is in the menu.
 */
export function Menu({ label, description, className, icon, shortcuts = [], onOpen, children }: { label: string; description?: string; className?: string; icon: ReactNode; shortcuts?: readonly Shortcut[]; onOpen?: () => void; children: ReactNode }) {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  // Keys of the popover itself would also work while the focus is elsewhere.
  const items = useRef<HTMLDivElement>(null);
  useShortcuts(items, shortcuts.map(shortcut => ({
    ...shortcut, run: () => items.current?.querySelector<HTMLButtonElement>(`[aria-keyshortcuts="${ariaKeys(shortcut)}"]`)?.click(),
  })));
  return (
    <>
      <button type="button" className={className} aria-label={label} aria-description={description} title={label} popoverTarget={id}>
        {icon}
      </button>
      <Popover id={id} ref={menu} className="popover menu" onClick={() => menu.current?.hidePopover()} onToggle={({ newState, currentTarget }) => {
        // A long menu would open where it was scrolled to the last time.
        if (newState !== "open") return;
        currentTarget.scrollTop = 0;
        onOpen?.();
      }}>
        <div ref={items}>{children}</div>
      </Popover>
    </>
  );
}

const Presence = createContext({ isLeaving: false, onGone: () => {} });

/** Skips every update while the dialog leaves, so it fades out with what it last showed. */
const Kept = memo(({ children }: { isLeaving: boolean; children: ReactNode }) => children, (_, { isLeaving }) => isLeaving);

/** Around a dialog that fades out before it is removed. The owner removes it on `onGone`. */
export function DialogPresence({ isLeaving, onGone, children }: { isLeaving: boolean; onGone: () => void; children: ReactNode }) {
  return (
    <Presence value={{ isLeaving, onGone }}>
      <Kept isLeaving={isLeaving}>{children}</Kept>
    </Presence>
  );
}

/**
 * Runs while the dialog around it can still be measured. Once it has closed, nothing in it has a size or a scroll position.
 * Put it inside of the dialog, because React cleans up what is inside first.
 */
export function BeforeClose({ run }: { run: () => void }) {
  const { isLeaving } = useContext(Presence);
  const report = useEffectEvent(run);
  useLayoutEffect(() => (isLeaving ? undefined : () => report()), [isLeaving]);
  return null;
}

/** As long as the usual pause between the two clicks of a double click. */
const doubleClickTime = 500;

/** The second click of a double click belongs to the dialog that has just closed, not to what was behind it. */
function ignoreSecondClick() {
  const ignore = (event: MouseEvent) => {
    if (event.detail < 2) return;
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener("click", ignore, true);
  setTimeout(() => window.removeEventListener("click", ignore, true), doubleClickTime);
}

function isOutside({ currentTarget, clientX, clientY }: ReactMouseEvent) {
  const { left, right, top, bottom } = currentTarget.getBoundingClientRect();
  return clientX < left || clientX > right || clientY < top || clientY > bottom;
}

/** For the `ref` of a button. A dialog gives the focus to its first button, unless one has this attribute. React's `autoFocus` sets none. */
export const focusFirst = (button: HTMLButtonElement | null) => void button?.setAttribute("autofocus", "");

/**
 * Closes on Escape and on a click outside. Text selected by dragging out of the dialog does not count as one.
 * With `isChanged`, a click outside does nothing, because a slip would lose what was entered.
 */
export function Dialog({ label, className, isChanged = false, onClose, shortcuts = [], allow, pickers, children }: { label: string; className?: string; isChanged?: boolean; shortcuts?: readonly Binding[]; allow?: readonly Shortcut[]; pickers?: boolean; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useShortcuts(dialog, pickers ? [...shortcuts, ...pickerKeys.map(shortcut => ({
    ...shortcut, editing: true, run: () => {
      const button = dialog.current?.querySelector<HTMLButtonElement>(`[data-shortcut="${shortcut.key}"]`);
      if (!button?.dispatchEvent(new Event(pickerPressed, { cancelable: true }))) return;
      button.focus();
      button.click();
    },
  }))] : shortcuts, allow);
  const isPressedOutside = useRef(false);
  const { isLeaving, onGone } = useContext(Presence);
  const reportGone = useEffectEvent(onGone);
  useLayoutEffect(() => {
    const element = dialog.current!;
    if (isLeaving) {
      ignoreSecondClick();
      // Already closed by the cleanup below. The styles keep it in view until its fade ends.
      void Promise.allSettled(element.getAnimations({ subtree: true }).map(({ finished }) => finished)).then(() => reportGone());
      return;
    }
    element.showModal();
    // A cleanup runs before React focuses new fields. Until the dialog is closed, the page behind it refuses focus.
    return () => element.close();
  }, [isLeaving]);

  return (
    <dialog
      ref={dialog}
      className={`dialog ${className ?? ""}`}
      aria-label={label}
      inert={isLeaving}
      onMouseDown={(event) => {
        // With a list open, the click closes only that list.
        isPressedOutside.current = isOutside(event) && !event.currentTarget.querySelector(":popover-open");
      }}
      onClick={(event) => {
        // Not `closedby="any"`: it would also close on the second click of the double click that opened the dialog.
        if (event.detail === 1 && event.target === event.currentTarget && isPressedOutside.current && isOutside(event) && !isChanged) onClose();
      }}
      onCancel={(event) => {
        // Also arrives from a file picker inside, and through React from a dialog on top.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
    >
      {children}
      <button type="button" className="quiet close" aria-label="Close" onClick={onClose}>
        <Icon name="close" />
      </button>
    </dialog>
  );
}
