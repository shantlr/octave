import type { CommandSummary, TerminalPlace } from "@octave/contracts/terminal";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Icon } from "../controls.tsx";
import { Popover } from "../ui/popover.tsx";
import { addCommand, editCommand, loadCommands, runCommand, tabsOf, useTerminalStore } from "./store.ts";

interface RunMenuProps {
  place: TerminalPlace;
  repositoryName: string;
  /** The project has more than one, so the menu says which one this is. */
  hasSeveral: boolean;
  className: string;
  /** For a button without words. */
  label?: string;
  /** Before the command starts, so its output is in sight. */
  onRun?: () => void;
  children: ReactNode;
}

/** The button and its list of the saved commands of a repository. The header and the terminal have the same one. */
export function RunMenu({ place, repositoryName, hasSeveral, className, label, onRun, children }: RunMenuProps) {
  const id = useId();
  const popover = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const close = () => popover.current?.hidePopover();
  return (
    <>
      <button type="button" className={className} aria-label={label} title={label} aria-expanded={isOpen} popoverTarget={id}>
        {children}
      </button>
      <Popover
        id={id}
        ref={popover}
        className="popover run-menu"
        role="group"
        aria-label="Saved commands"
        // Drawn before it is seen, so it does not grow in front of the person.
        onBeforeToggle={({ newState }) => flushSync(() => setIsOpen(newState === "open"))}
      >
        {isOpen && (
          <Commands
            place={place}
            placeholder={hasSeveral ? `Find a command in ${repositoryName}…` : "Find a command…"}
            onChoose={(command) => {
              close();
              onRun?.();
              void runCommand(place, command);
            }}
            onAdd={() => {
              close();
              addCommand(place, repositoryName);
            }}
            onEdit={(command) => {
              close();
              void editCommand(place, repositoryName, command.id);
            }}
          />
        )}
      </Popover>
    </>
  );
}

function Commands({ place, placeholder, onChoose, onAdd, onEdit }: { place: TerminalPlace; placeholder: string; onChoose: (command: CommandSummary) => void; onAdd: () => void; onEdit: (command: CommandSummary) => void }) {
  const all = useTerminalStore(({ commands }) => commands[place.repositoryId]);
  const spaces = useTerminalStore((state) => state.spaces);
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const listId = useId();
  const wanted = text.trim().toLowerCase();
  const found = all?.filter(({ name, command }) => `${name} ${command}`.toLowerCase().includes(wanted)) ?? [];
  const running = new Set(tabsOf(spaces, place).filter(({ status }) => status === "running").map(({ commandId }) => commandId));

  useEffect(() => void loadCommands(place), [place.discussionId, place.repositoryId]);
  // The list is not in sight yet when this is drawn.
  useEffect(() => {
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  useLayoutEffect(() => void results.current?.querySelector("[data-active]")?.scrollIntoView({ block: "nearest" }), [active]);

  const press = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step !== undefined && found.length > 0) {
      event.preventDefault();
      setActive((active + step + found.length) % found.length);
    }
    if (event.key === "Enter" && found[active]) {
      event.preventDefault();
      onChoose(found[active]);
    }
  };

  return (
    <>
      <input
        ref={input}
        aria-label="Find a command"
        placeholder={placeholder}
        spellCheck={false}
        aria-controls={listId}
        aria-activedescendant={found[active] && `${listId}-${found[active].id}`}
        value={text}
        onChange={({ target }) => {
          setText(target.value);
          setActive(0);
        }}
        onKeyDown={press}
      />
      <div ref={results} id={listId} className="results">
        {found.map((command, index) => {
          const { id, name, command: line, port } = command;
          return (
            <div key={id} className="result" data-active={index === active || undefined}>
              <button type="button" id={`${listId}-${id}`} className="item" title={line} onClick={() => onChoose(command)}>
                <span>{name}</span>
                {port && <em>{port.passes && port.mode === "free" ? "free port" : `:${port.number}`}</em>}
                <code>{running.has(id) ? "running" : line}</code>
              </button>
              <button type="button" className="quiet edit" aria-label={`Edit ${name}`} onClick={() => onEdit(command)}>
                Edit
              </button>
            </div>
          );
        })}
        {all && found.length === 0 && <p>{all.length === 0 ? "No command is saved yet." : "No command found."}</p>}
      </div>
      <button type="button" className="item add" onClick={onAdd}>
        <Icon name="plus" /> Add command…
      </button>
    </>
  );
}
