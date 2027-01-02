import { Popover } from "./ui/popover.tsx";
import { useEffect, useEffectEvent, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "./controls.tsx";
import { pickerKeys, pickerPressed, shortcutHint, shortcutKeys } from "./shortcuts.ts";
import { Typeahead } from "./typeahead.ts";

export interface SelectOption {
  value: string;
  label: string;
  description?: string | undefined;
  /** Beside the name in the list. */
  badge?: string;
  disabled?: boolean;
}

/** Options under a heading. A disabled group disables all of them. */
export interface SelectGroup {
  label: string;
  disabled?: boolean;
  options: SelectOption[];
}

/** A button only as wide as its text. The label is read aloud and shown as a tooltip. */
interface CompactTrigger {
  showHeading?: boolean;
  icon?: ReactNode;
  /** Takes the place of the name of the chosen option. */
  text?: string;
  /** Repeats the text in the tooltip and in the accessible name, for where the button has no room for all of it. */
  namesChoice?: boolean;
  /** Shown as Command or Control with Shift and this letter. The dialog around the field handles the keys and clicks the button. */
  shortcut?: string;
  /** The shortcut chooses the next option and leaves the list as it is. It opens the list only when there is no other option. */
  switches?: boolean;
  /** Asks for attention, because nothing can start with this choice. */
  isMissing?: boolean;
}

interface SelectProps {
  hint?: string | undefined;
  label: string;
  options: (SelectOption | SelectGroup)[];
  compact?: CompactTrigger;
  showDescriptions?: boolean;
  value: string;
  disabled?: boolean;
  /** Also reports the option that is there already. For a default, which only becomes a choice when the person takes it. */
  reportsSame?: boolean;
  onChange: (value: string) => void;
}

const pageSize = 10;

/**
 * A labelled field that offers one choice from a list, after the "select-only combobox" pattern of the ARIA practices.
 * Focus never leaves the button. `aria-activedescendant` tells assistive technology which option the keys are on.
 */
export function Select({ hint: description, label, options: entries, compact, showDescriptions, value, disabled = false, reportsSame = false, onChange }: SelectProps) {
  const id = useId();
  // The keys move through all options in the order on screen, whatever group they are in.
  const options = entries.flatMap((entry) => ("options" in entry ? entry.options.map((option) => (entry.disabled ? { ...option, disabled: true } : option)) : entry));
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const typeahead = useRef(new Typeahead());
  const [isOpen, setIsOpen] = useState(false);
  /** The option the keys and the pointer are on. It is chosen only by Enter, Space, Tab or a click. */
  const [active, setActive] = useState(value);
  // While it is closed, the last visit must not decide where the next one starts.
  const current = isOpen ? active : value;
  const activeIndex = options.findIndex((option) => option.value === current);
  const valueIndex = options.findIndex((option) => option.value === value);
  const enabled = options.filter((option) => !option.disabled);

  /** The next enabled option in the order on screen. After the last one, it starts again. */
  const next = compact?.switches ? [...options.slice(valueIndex + 1), ...options.slice(0, Math.max(valueIndex, 0))].find((option) => !option.disabled) : undefined;
  /** What the shortcut chose last. It is announced, because the focus is somewhere else. */
  const [switchedTo, setSwitchedTo] = useState<string>();
  const onShortcut = useEffectEvent((event: Event) => {
    if (disabled || !next) return;
    event.preventDefault();
    setSwitchedTo(next.value);
    // An open list stays open, with the keys on the new choice.
    setActive(next.value);
    onChange(next.value);
  });
  useEffect(() => {
    const element = button.current!;
    element.addEventListener(pickerPressed, onShortcut);
    return () => element.removeEventListener(pickerPressed, onShortcut);
  }, []);

  const scrollToActive = () => document.getElementById(`${id}-${activeIndex}`)?.scrollIntoView({ block: "nearest" });
  useEffect(() => {
    if (isOpen) scrollToActive();
  }, [isOpen, activeIndex]);
  // What an agent offers can change while its list is open.
  useEffect(() => {
    if (disabled) list.current!.hidePopover();
  }, [disabled]);

  // The source anchors the list to the button, as a click on it does.
  const open = () => list.current!.showPopover({ source: button.current! });
  const close = () => list.current!.hidePopover();
  const choose = (option: SelectOption | undefined) => {
    if (option?.disabled) return;
    close();
    if (option && (reportsSame || option.value !== value)) onChange(option.value);
  };

  const move = (steps: number) => {
    const ahead = steps > 0 ? options.slice(activeIndex + 1) : options.slice(0, Math.max(activeIndex, 0)).reverse();
    const reachable = ahead.filter((option) => !option.disabled);
    const target = reachable[Math.min(Math.abs(steps), reachable.length) - 1];
    if (target) setActive(target.value);
  };

  const search = (character: string, at: number) => {
    const match = options[typeahead.current.find(character, at, options.map((option) => (option.disabled ? undefined : option.label)), activeIndex)];
    if (match) setActive(match.value);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const { key, altKey, ctrlKey, metaKey, repeat, timeStamp, nativeEvent } = event;
    if (ctrlKey || metaKey || nativeEvent.isComposing) return;
    if (key === "Tab") {
      if (isOpen) choose(options[activeIndex]);
      // The owner may have moved the focus. Tab would go on from there and skip it.
      if (document.activeElement !== button.current) event.preventDefault();
      return;
    }

    const isTyping = typeahead.current.isTyping(timeStamp);
    if (key.length === 1 && !altKey && (key !== " " || isTyping)) {
      event.preventDefault();
      if (!isOpen) open();
      search(key, timeStamp);
      return;
    }

    if (key === "Enter" || key === " ") {
      // The browser opens the list, as for any button. A key that is held down must not also choose.
      if (!isOpen && !repeat) return;
      event.preventDefault();
      if (!repeat) choose(options[activeIndex]);
      return;
    }
    if (key === "Escape") {
      if (!isOpen) return;
      // Closes the list only, not the dialog or popover around it.
      event.preventDefault();
      close();
      return;
    }

    const isOpening = !isOpen && ["ArrowDown", "ArrowUp", "Home", "End"].includes(key);
    if (isOpening) open();
    else if (!isOpen) return;
    if (key === "Home") setActive(enabled[0]?.value ?? value);
    else if (key === "End") setActive(enabled.at(-1)?.value ?? value);
    else if (key === "PageDown") move(pageSize);
    else if (key === "PageUp") move(-pageSize);
    else if (key === "ArrowUp" && altKey && !isOpening) choose(options[activeIndex]);
    else if (key === "ArrowDown" || key === "ArrowUp") {
      if (!isOpening) move(key === "ArrowDown" ? 1 : -1);
    } else return;
    event.preventDefault();
  };

  const naming = compact ? { "aria-label": label } : { "aria-labelledby": `${id}-label` };
  const fullName = compact?.namesChoice ? `${label}: ${compact.text}` : label;
  const shortcut = compact?.shortcut;
  const hint = shortcut && shortcutHint(shortcut);

  const renderOption = (option: SelectOption) => {
    const index = options.findIndex(({ value }) => value === option.value);
    const { disabled } = options[index]!;
    return (
      <div
        key={option.value}
        id={`${id}-${index}`}
        role="option"
        data-value={option.value}
        data-active={option.value === current || undefined}
        aria-selected={option.value === value}
        aria-disabled={disabled || undefined}
        title={option.description}
        // Not on enter, which also happens when the keys scroll the list under a resting pointer.
        onPointerMove={() => !disabled && setActive(option.value)}
        onClick={() => choose(options[index])}
      >
        <span>{option.label}{option.badge && <> <em className="default-badge">{option.badge}</em></>}{showDescriptions && option.description && <small>{option.description}</small>}</span>
        {option.value === value && <Icon name="check" small />}
      </div>
    );
  };

  const field = (
    <>
      <button
        ref={button}
        type="button"
        role="combobox"
        className={compact ? `select compact${compact.isMissing ? " missing" : ""}` : "select"}
        {...naming}
        {...(compact && { "aria-label": fullName, title: `${fullName}${hint ? ` (${hint}${next ? " switches" : ""})` : ""}` })}
        data-shortcut={shortcut}
        aria-keyshortcuts={shortcut && shortcutKeys(shortcut)}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={`${id}-list`}
        aria-activedescendant={isOpen && activeIndex >= 0 ? `${id}-${activeIndex}` : undefined}
        popoverTarget={`${id}-list`}
        disabled={disabled}
        onKeyDown={onKeyDown}
        onBlur={close}
      >
        {compact?.icon}
        <span>{compact?.text ?? options.find((option) => option.value === value)?.label}</span>
        {hint && <kbd aria-hidden>{hint}</kbd>}
        <Icon name="down" small />
      </button>
      <Popover
        id={`${id}-list`}
        ref={list}
        allow={pickerKeys}
        role="listbox"
        tabIndex={-1}
        className="popover options"
        {...naming}
        // Runs before the list is shown, however it was opened, so the first key already finds it open.
        onBeforeToggle={(event) => {
          const willOpen = event.newState === "open";
          setIsOpen(willOpen);
          typeahead.current.reset();
          if (willOpen) setActive(value);
        }}
        // React passes this on to parents, and a popover around the field would take it for its own.
        onToggle={(event) => {
          event.stopPropagation();
          // When the browser opens the list, the effect above runs before there is anything to scroll.
          if (event.newState === "open") scrollToActive();
        }}
        // Keeps the focus on the button.
        onMouseDown={(event) => event.preventDefault()}
      >
        {compact?.showHeading && <div role="presentation" className="heading">{label} {hint && <kbd>{hint}</kbd>}</div>}
        {entries.map((entry, index) =>
          "options" in entry ? (
            <div key={`group-${index}`} role="group" aria-labelledby={`${id}-group-${index}`}>
              <div id={`${id}-group-${index}`} role="presentation" className="heading">{entry.label}</div>
              {entry.options.map(renderOption)}
            </div>
          ) : renderOption(entry),
        )}
      </Popover>
      {compact?.switches && <div className="switched-to" role="status">{switchedTo === value && fullName}</div>}
    </>
  );

  if (compact) return field;
  return (
    <div className="field">
      <span id={`${id}-label`} onClick={() => button.current!.focus()}>
        {label}{description && <small aria-hidden>{description}</small>}
      </span>
      {field}
    </div>
  );
}
