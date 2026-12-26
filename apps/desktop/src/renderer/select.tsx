import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Icon } from "./controls.tsx";

export interface SelectOption {
  value: string;
  label: string;
  description?: string | undefined;
  disabled?: boolean;
}

interface SelectProps {
  label: string;
  options: SelectOption[];
  showDescriptions?: boolean;
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}

/** A pause this long starts a new word when an option is searched by typing. */
const typingPause = 500;
const pageSize = 10;

/**
 * A labelled field that offers one choice from a list, after the "select-only combobox" pattern of the ARIA practices.
 * Focus never leaves the button. `aria-activedescendant` tells assistive technology which option the keys are on.
 */
export function Select({ label, options, showDescriptions, value, disabled = false, onChange }: SelectProps) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const [isOpen, setIsOpen] = useState(false);
  /** The option the keys and the pointer are on. It is chosen only by Enter, Space, Tab or a click. */
  const [active, setActive] = useState(value);
  // While it is closed, the last visit must not decide where the next one starts.
  const current = isOpen ? active : value;
  const activeIndex = options.findIndex((option) => option.value === current);
  const enabled = options.filter((option) => !option.disabled);

  const scrollToActive = () => list.current!.children[activeIndex]?.scrollIntoView({ block: "nearest" });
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
    if (option && option.value !== value) onChange(option.value);
  };

  const move = (steps: number) => {
    const ahead = steps > 0 ? options.slice(activeIndex + 1) : options.slice(0, Math.max(activeIndex, 0)).reverse();
    const reachable = ahead.filter((option) => !option.disabled);
    const target = reachable[Math.min(Math.abs(steps), reachable.length) - 1];
    if (target) setActive(target.value);
  };

  const search = (character: string, at: number) => {
    const isNewWord = at - typed.current.at > typingPause;
    const text = (isNewWord ? "" : typed.current.text) + character.toLowerCase();
    typed.current = { text, at };
    // The same letter again goes to the next option that starts with it.
    const isRepeated = [...text].every((other) => other === text[0]);
    const start = isRepeated ? activeIndex + 1 : Math.max(activeIndex, 0);
    const wanted = isRepeated ? text[0]! : text;
    const match = [...options.slice(start), ...options.slice(0, start)].find((option) => !option.disabled && option.label.toLowerCase().startsWith(wanted));
    if (match) setActive(match.value);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const { key, altKey, ctrlKey, metaKey, repeat, timeStamp, nativeEvent } = event;
    if (ctrlKey || metaKey || nativeEvent.isComposing) return;
    if (key === "Tab") {
      if (isOpen) choose(options[activeIndex]);
      return;
    }

    const isTyping = typed.current.text !== "" && timeStamp - typed.current.at <= typingPause;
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

  return (
    <div className="field">
      <span id={`${id}-label`} onClick={() => button.current!.focus()}>
        {label}
      </span>
      <button
        ref={button}
        type="button"
        role="combobox"
        className="select"
        aria-labelledby={`${id}-label`}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={`${id}-list`}
        aria-activedescendant={isOpen && activeIndex >= 0 ? `${id}-${activeIndex}` : undefined}
        popoverTarget={`${id}-list`}
        disabled={disabled}
        onKeyDown={onKeyDown}
        onBlur={close}
      >
        <span>{options.find((option) => option.value === value)?.label}</span>
        <Icon name="down" />
      </button>
      <div
        id={`${id}-list`}
        ref={list}
        popover="auto"
        role="listbox"
        tabIndex={-1}
        className="popover options"
        aria-labelledby={`${id}-label`}
        // Runs before the list is shown, however it was opened, so the first key already finds it open.
        onBeforeToggle={(event) => {
          const willOpen = event.newState === "open";
          setIsOpen(willOpen);
          typed.current = { text: "", at: 0 };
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
        {options.map((option, index) => (
          <div
            key={option.value}
            id={`${id}-${index}`}
            role="option"
            data-value={option.value}
            data-active={option.value === current || undefined}
            aria-selected={option.value === value}
            aria-disabled={option.disabled || undefined}
            title={option.description}
            // Not on enter, which also happens when the keys scroll the list under a resting pointer.
            onPointerMove={() => !option.disabled && setActive(option.value)}
            onClick={() => choose(option)}
          >
            <span>{option.label}{showDescriptions && option.description && <small>{option.description}</small>}</span>
            {option.value === value && <Icon name="check" />}
          </div>
        ))}
      </div>
    </div>
  );
}
