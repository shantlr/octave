import { Popover } from "./ui/popover.tsx";
import type { AgentCatalog, AgentDefault, ModelRef } from "@octave/contracts";
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Icon } from "./controls.tsx";
import { explainNoAgents } from "./agent-choice.tsx";
import { ModelLabel, ModelLogo } from "./model-label.tsx";
import { hasLogo } from "./agent-logo.tsx";
import { isSameModel, modelName, modelOptions, nextPinned, type ModelOption } from "./model-options.ts";
import { pickerKeys, pickerPressed, shortcutHint, shortcutKeys } from "./shortcuts.ts";
import { Typeahead } from "./typeahead.ts";
import "./model-picker.css";

interface Props {
  variant?: "compact" | "field";
  label: string;
  /** Stands in for the logo while there is none. */
  icon?: ReactNode;
  catalog: AgentCatalog;
  pins: ModelRef[];
  /** The explicit choice. `null` when there is none, also while the project default applies. */
  value: AgentDefault;
  /** Offers to follow the default of the project. Only a new discussion has one to follow. */
  projectDefault?: { agent: AgentDefault; isChosen: boolean; onChoose: () => void };
  disabled?: boolean;
  onChange: (model: { backendId: string; modelId: string | null }) => void;
}

const shortcut = "M";
/** How long the strip stays after the last switch. */
const stripTime = 900;
const glide = { duration: 200, easing: "cubic-bezier(0.23, 1, 0.32, 1)" };
const pinOf = (element: Element) => element.getAttribute("data-pin");
const pinKey = ({ backendId, modelId }: Pick<ModelOption, "backendId" | "modelId">) => JSON.stringify([backendId, modelId]);

/**
 * Chooses a model, with the pinned ones on top. Pins belong to the workspace, so each picker shows the same ones.
 * The focus moves into the list, because every line can have a second button for its pin.
 * With pins, the shortcut goes to the next pinned model and leaves the list closed.
 */
export function ModelPicker({ variant = "compact", label, icon, catalog, pins, value, projectDefault, disabled = false, onChange }: Props) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const nameOnButton = useRef<HTMLSpanElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const typeahead = useRef(new Typeahead());
  /** The pin that was just used. Its line moves to another section, which would lose the focus. */
  const moved = useRef<{ key: string; byPointer: boolean }>(undefined);
  const [isOpen, setIsOpen] = useState(false);
  /** `undefined` until the user decides. */
  const [expanded, setExpanded] = useState<boolean>();
  const [problem, setProblem] = useState("");
  /** The last switch by shortcut, while its strip is up. A new object for each one, so the time starts again. */
  const [switched, setSwitched] = useState<object>();
  const inUse = projectDefault?.isChosen ? projectDefault.agent : value;
  const { pinned, current, groups } = modelOptions(catalog, pins, value);
  const agentName = inUse && catalog.backends.find(({ id }) => id === inUse.backendId)?.name;
  const inUseName = [...new Set([agentName, modelName(catalog, inUse)])].filter(Boolean).join(" · ");
  const noAgents = explainNoAgents(catalog);
  const isExpanded = expanded ?? pinned.length === 0;
  const landed = value ? pinned.find((option) => isSameModel(option, value)) : undefined;
  const showsStrip = switched !== undefined && landed !== undefined && !isOpen && !disabled;

  // What an agent offers can change while its list is open.
  useEffect(() => {
    if (disabled) list.current!.hidePopover();
  }, [disabled]);
  useLayoutEffect(() => {
    const pin = moved.current;
    moved.current = undefined;
    if (!pin || document.activeElement !== document.body) return;
    const target = [...list.current!.querySelectorAll<HTMLElement>("[data-pin]")].find((element) => pinOf(element) === pin.key);
    // A click keeps its place in the list, so the next model can be pinned right away.
    target?.focus({ preventScroll: pin.byPointer });
  }, [pins]);

  /** The lines that the arrows reach, in the order on screen. */
  const stops = () => [...list.current!.querySelectorAll<HTMLElement>(".model:enabled:not(details:not([open]) *), summary")];
  const enter = () => {
    const targets = stops();
    (targets.find((element) => element.ariaPressed === "true") ?? targets[0] ?? list.current!).focus();
  };
  const close = () => list.current!.hidePopover();
  const toggle = () => {
    if (isOpen) return close();
    // The source anchors the list to the button.
    list.current!.showPopover({ source: button.current! });
    enter();
  };

  /** Changes the model. The button glides to the width of the new name, so what stands next to it does not jump. */
  const change = (run: () => void) => {
    const element = nameOnButton.current!;
    // In the middle of a glide, this is where the next one goes on from.
    const from = getComputedStyle(element).width;
    flushSync(run);
    for (const animation of element.getAnimations()) animation.cancel();
    const to = getComputedStyle(element).width;
    if (from === to || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Cut off without dots on the way, which would flicker.
    element.animate([{ width: from, textOverflow: "clip" }, { width: to, textOverflow: "clip" }], glide);
  };

  const onShortcut = useEffectEvent((event: Event) => {
    // An open list closes, as with a click on the button.
    if (disabled || list.current!.matches(":popover-open")) return;
    const next = nextPinned(catalog, pins, pinned, inUse);
    if (!next) return;
    event.preventDefault();
    // Another picker closes its list when it loses the focus. It can also go away together with the old model.
    if (document.activeElement?.role === "combobox") button.current!.focus();
    change(() => {
      setSwitched({});
      if (!value || !isSameModel(next, value)) onChange({ backendId: next.backendId, modelId: next.modelId });
    });
  });
  useEffect(() => {
    const element = button.current!;
    element.addEventListener(pickerPressed, onShortcut);
    return () => element.removeEventListener(pickerPressed, onShortcut);
  }, []);
  useEffect(() => {
    if (!switched) return;
    const hide = () => setSwitched(undefined);
    const timer = setTimeout(hide, stripTime);
    document.addEventListener("input", hide);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("input", hide);
    };
  }, [switched]);

  const pin = async (option: ModelOption, isPinned: boolean, byPointer: boolean) => {
    if (option.modelId === null) return;
    setProblem("");
    // The full list stays open for the next pin, and shows where an unpinned model went.
    setExpanded(isExpanded || !isPinned);
    moved.current = { key: pinKey(option), byPointer };
    const result = await window.octave.pinModel({ backendId: option.backendId, modelId: option.modelId }, isPinned).catch(() => undefined);
    if (result?.status === "accepted") return;
    moved.current = undefined;
    setProblem(`${option.name} was not ${isPinned ? "pinned" : "unpinned"}. Try again.`);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const { key, altKey, ctrlKey, metaKey, shiftKey, repeat, timeStamp, nativeEvent } = event;
    if (nativeEvent.isComposing) return;
    if (key === "Enter" && (repeat || metaKey || ctrlKey)) {
      // Neither a held key nor the shortcut that sends may choose the line under the focus.
      event.preventDefault();
      return;
    }
    if (altKey || ctrlKey || metaKey) return;
    if (key === "Escape") {
      // Closes the list only, not the dialog around it.
      event.preventDefault();
      close();
      return;
    }
    const targets = stops();
    const line = document.activeElement?.closest(".model-line")?.querySelector<HTMLElement>(".model") ?? (document.activeElement as HTMLElement);
    const isTyping = typeahead.current.isTyping(timeStamp);
    if (key.length === 1 && (key !== " " || isTyping)) {
      event.preventDefault();
      const names = targets.map((element) => element.querySelector(".name")?.textContent ?? undefined);
      targets[typeahead.current.find(key, timeStamp, names, targets.indexOf(line))]?.focus();
      return;
    }
    if (shiftKey) return;
    if (key === "Home") targets[0]?.focus();
    else if (key === "End") targets.at(-1)?.focus();
    else if (key === "ArrowDown" || key === "ArrowUp") {
      const isAhead = (element: HTMLElement) => (line.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
      const others = targets.filter((element) => element !== line);
      const next = key === "ArrowDown" ? (others.find(isAhead) ?? others[0]) : (others.findLast((element) => !isAhead(element)) ?? others.at(-1));
      next?.focus();
    } else return;
    event.preventDefault();
  };

  const renderModel = (name: string, isChosen: boolean, isDisabled: boolean, choose: () => void, source?: string) => (
    <button
      type="button"
      className="model"
      aria-pressed={isChosen}
      disabled={isDisabled}
      onClick={() => {
        close();
        if (!isChosen) change(choose);
      }}
    >
      <span className="check" aria-hidden>{isChosen && "✓"}</span>
      <span className="name">{name}</span>
      {source && <small>{source}</small>}
    </button>
  );
  const renderOption = (option: ModelOption, showSource = false) => {
    const isPinned = pinned.includes(option);
    const action = `${isPinned ? "Unpin" : "Pin"} ${option.name}`;
    const isChosen = value !== null && isSameModel(option, value);
    return (
      <div key={pinKey(option)} className="model-line">
        {renderModel(option.name, isChosen, option.disabled, () => onChange({ backendId: option.backendId, modelId: option.modelId }), showSource ? option.source : undefined)}
        {option.isPinnable && (
          <button type="button" className="pin" data-pin={pinKey(option)} aria-label={action} title={action} aria-pressed={isPinned} onClick={(event) => void pin(option, !isPinned, event.detail > 0)}>
            <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden><path d="M14 3l7 7-3 1-4 5v4L4 10h4l5-4zM9 15l-6 6" /></svg>
          </button>
        )}
      </div>
    );
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        role="combobox"
        className={`select ${variant === "compact" ? "compact" : "model-field"}${showsStrip ? " switched" : ""}`}
        aria-label={label}
        title={`${label}${inUseName && `: ${inUseName}`} (${shortcutHint(shortcut)})`}
        data-shortcut={shortcut}
        aria-keyshortcuts={shortcutKeys(shortcut)}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-controls={`${id}-list`}
        // Tells the browser that a press on this button is not one outside the list.
        popoverTarget={`${id}-list`}
        disabled={disabled}
        onClick={(event) => {
          // Opened here instead, so the focus is in the list before the next key.
          event.preventDefault();
          toggle();
        }}
        onKeyDown={(event) => {
          if ((event.key !== "ArrowDown" && event.key !== "ArrowUp") || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          event.preventDefault();
          if (isOpen) enter();
          else toggle();
        }}
      >
        {inUse && hasLogo(inUse.backendId) ? <ModelLogo agent={inUse} /> : icon}
        <span ref={nameOnButton}><ModelLabel catalog={catalog} agent={inUse} /></span>
        {variant === "compact" && <kbd aria-hidden>{shortcutHint(shortcut)}</kbd>}
        <Icon name="down" />
      </button>
      {/* Not a popover: those take the keys, and this must not get in the way of typing. */}
      <div className={showsStrip ? "pinned-strip shown" : "pinned-strip"} aria-hidden>
        {pinned.map((option) => <span key={pinKey(option)} className={option === landed ? "chosen" : undefined}>{option.name}</span>)}
      </div>
      <div className="switched-to" role="status">{showsStrip && `${label}: ${landed.name}`}</div>
      <Popover
        id={`${id}-list`}
        ref={list}
        allow={pickerKeys}
        role="dialog"
        aria-label={label}
        tabIndex={-1}
        className="popover options model-picker"
        onKeyDown={onKeyDown}
        onBeforeToggle={(event) => {
          const willOpen = event.newState === "open";
          setIsOpen(willOpen);
          typeahead.current.reset();
          if (willOpen) return;
          setExpanded(undefined);
          setProblem("");
        }}
        // React passes this on to parents, and a popover around the field would take it for its own.
        onToggle={(event) => event.stopPropagation()}
        onBlur={({ relatedTarget, currentTarget }) => {
          if (relatedTarget && relatedTarget !== button.current && !currentTarget.contains(relatedTarget)) close();
        }}
      >
        {projectDefault && (
          <div className="model-line">
            {renderModel(`Project default · ${modelName(catalog, projectDefault.agent) ?? "Not set"}`, projectDefault.isChosen && projectDefault.agent !== null, projectDefault.agent === null, projectDefault.onChoose)}
          </div>
        )}
        {problem && <p role="alert">{problem}</p>}
        {pinned.length > 0 && (
          <div role="group" aria-label="Pinned models">
            <div className="heading" aria-hidden>Pinned</div>
            {pinned.map((option) => renderOption(option, true))}
          </div>
        )}
        {current && (
          <div role="group" aria-label="Current model">
            <div className="heading" aria-hidden>Current</div>
            {renderOption(current, true)}
          </div>
        )}
        {noAgents && <p className="no-agents" role="status">{noAgents}</p>}
        <details open={isExpanded} hidden={groups.length === 0}>
          <summary
            // The focused line can end up below the edge while the list grows. The browser does not report the end of that
            // growth, but the arrow here turns for just as long. Listening on the whole list would also catch the buttons,
            // which fade under the pointer, and pull the list away from where the user scrolled it.
            onTransitionEnd={({ currentTarget }) => currentTarget.parentElement!.contains(document.activeElement) && document.activeElement!.scrollIntoView({ block: "nearest" })}
            onClick={(event) => {
              event.preventDefault();
              setExpanded(!isExpanded);
            }}
          >
            All models
          </summary>
          {groups.map(({ backendId, name, options }) => (
            <div key={backendId} role="group" aria-label={name}>
              <div className="heading" aria-hidden>{name}</div>
              {options.map((option) => renderOption(option))}
            </div>
          ))}
        </details>
      </Popover>
    </>
  );
}
