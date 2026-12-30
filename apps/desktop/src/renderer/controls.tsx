import { ariaKeys, pickerKeys, pickerPressed } from "./shortcuts.ts";
import { Popover } from "./ui/popover.tsx";
import { useShortcuts } from "./ui/keys.ts";
import type { Binding, Shortcut } from "./ui/resolve.ts";
import type { Project } from "@octave/contracts";
import { createContext, memo, useContext, useEffectEvent, useId, useLayoutEffect, useRef, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";

const paths = {
  search: "M11 6.5a4.5 4.5 0 1 1-9 0 4.5 4.5 0 1 1 9 0M10 10l4 4",
  note: "M4 2h8q1.6 0 1.6 1.6v6L9.2 14H4q-1.6 0-1.6-1.6V3.6Q2.4 2 4 2ZM9.2 13.6v-3.2q0-.8.8-.8h3.6",
  repository: "M4 13h9V2H4a2 2 0 0 0-2 2v9a2 2 0 0 1 2-2h9M6 2v9",
  branch: "M4 10V2m8 4q0 5-6 6M6 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0M14 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  arrow: "M2 8h12m-4-4 4 4-4 4",
  pen: "M3 10 11.5 1.5l3 3L6 13l-4 1zM10 3l3 3",
  terminal: "M3 2h10q2 0 2 2v6q0 2-2 2H3q-2 0-2-2V4q0-2 2-2M5 14h6M8 12v2M4 5l2 2-2 2m4 0h3",
  code: "M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5",
  paperclip: "M13.5 7.2 8 12.7a3.4 3.4 0 0 1-4.8-4.8l5.6-5.6a2.3 2.3 0 0 1 3.2 3.2l-5.6 5.6a1.1 1.1 0 0 1-1.6-1.6l5.1-5.1",
  leave: "M6.5 3.5h-3v9h9v-3M9 2.5h4.5V7M13.5 2.5 7.5 8.5",
  plus: "M8 3v10M3 8h10",
  more: "M3.5 8h.01M8 8h.01M12.5 8h.01",
  close: "m4 4 8 8M12 4l-8 8",
  back: "M10 3 5 8l5 5",
  down: "m4 6 4 4 4-4",
  folder: "M1.5 4Q1.5 2.5 3 2.5H7L8.5 4.5H13Q14.5 4.5 14.5 6V12.5Q14.5 14 13 14H3Q1.5 14 1.5 12.5Z",
  panel: "M2 3H14V13H2Z M6.5 3V13",
  desktop: "M1.5 2.7h13v8.6h-13zM8 11.3V14M4.7 14h6.6",
  phone: "M4.7 1.3h6.6q.7 0 .7.7v12q0 .7-.7.7H4.7Q4 14.7 4 14V2q0-.7.7-.7M7.3 12.4h1.4",
  mockup: "M3.5 2h9a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM10 2v12",
  file: "M9 1.5H4A1.5 1.5 0 0 0 2.5 3v10A1.5 1.5 0 0 0 4 14.5h8a1.5 1.5 0 0 0 1.5-1.5V6L9 1.5ZM9 2v4h4",
  minus: "M3 8h10",
  check: "m3.5 8.5 3 3 6-7",
  changes: "M4 1.5h8A1.5 1.5 0 0 1 13.5 3v10a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 13V3A1.5 1.5 0 0 1 4 1.5M6.5 5.5h3M8 4v3M6.5 10.5h3",
  send: "M8 13V3M3.5 7.5 8 3l4.5 4.5",
  discussion: "M4.5 3h7A1.5 1.5 0 0 1 13 4.5v5a1.5 1.5 0 0 1-1.5 1.5H8l-3 2.5V11h-.5A1.5 1.5 0 0 1 3 9.5v-5A1.5 1.5 0 0 1 4.5 3z",
  comment: "M2.5 3h11v8h-6L4.5 13.5V11h-2z",
  details: "M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12M8 7.3v3.4M8 5.1h.01",
  idea: "M6 11.5h4M6.5 14h3M8 2a4.3 4.3 0 0 0-2.6 7.7c.4.3.6.8.6 1.3v.5h4V11c0-.5.2-1 .6-1.3A4.3 4.3 0 0 0 8 2",
  sparkle: "M8 2l1.6 4.4L14 8l-4.4 1.6L8 14l-1.6-4.4L2 8l4.4-1.6z",
  skill: "M5.5 3.5 1.5 8l4 4.5M10.5 3.5l4 4.5-4 4.5M9.3 2 6.7 14",
  knowledge: "M8 4C6.5 3 4.5 2.7 2.5 3v9.5c2-.3 4 0 5.5 1 1.5-1 3.5-1.3 5.5-1V3c-2-.3-4 0-5.5 1M8 4v9.5",
  brief: "M3.5 2h9v12h-9zM6 5.5h4M6 8h4M6 10.5h2.5",
  studio: "M2.5 3h11v10h-11zM2.5 6h11M6.5 6v7",
  canvas: "M5.5 2h5v3.5h-5zM1.5 10.5h5V14h-5zM9.5 10.5h5V14h-5zM8 5.5V8M4 10.5V8h8v2.5",
  settings: "M2 5h6M12 5h2M2 11h2M8 11h6M10 3.2v3.6M6 9.2v3.6",
  working: "M12 12a5.6 5.6 0 1 1 1.5-5",
  merged: "M3 8l3 3 7-7",
  disclosure: "M6 3.5 10.5 8 6 12.5",
  implementation: "M8 2.5 13.5 8 8 13.5 2.5 8z",
  alert: "M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12M8 5v3.6M8 11h.01",
  update: "M14 6.7A6 6 0 0 0 3.3 4L2 6M2 2v4h4M2 9.3A6 6 0 0 0 12.7 12L14 10M14 14v-4h-4",
  bell: "M3 11h10l-1.5-2V6a3.5 3.5 0 0 0-7 0v3zM6.5 13a1.6 1.6 0 0 0 3 0M8 1v1.5",
  agents: "M8 2 13.5 5v6L8 14l-5.5-3V5zM2.5 5 8 8l5.5-3M8 8v6",
  projects: "M2.5 2.5h4v4h-4zM9.5 2.5h4v4h-4zM2.5 9.5h4v4h-4zM9.5 9.5h4v4h-4z",
};

export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
      <path d={paths[name]} fill="none" stroke="currentColor" strokeWidth={name === "more" ? 2 : 1.5} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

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
