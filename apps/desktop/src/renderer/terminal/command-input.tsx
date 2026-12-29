import type { ScriptSuggestions, TerminalPlace } from "@octave/contracts/terminal";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTerminalStore } from "./store.ts";

interface CommandInputProps {
  place: TerminalPlace;
  value: string;
  onChange: (command: string) => void;
  /** One of the scripts was chosen, by its name in the file. */
  onScript: (command: string, script: string) => void;
}

/** Suggests the scripts of the repository while somebody types. Any other command can still be written. */
export function CommandInput({ place, value, onChange, onScript }: CommandInputProps) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [{ file, scripts }, setSuggestions] = useState<ScriptSuggestions>({ file: null, scripts: [] });
  const [isOpen, setIsOpen] = useState(false);
  const [active, setActive] = useState(0);
  const saved = useTerminalStore(({ commands }) => commands[place.repositoryId]);

  useEffect(() => {
    let isCurrent = true;
    void window.octaveTerminal.getScripts(place).then(
      (found) => {
        if (!isCurrent) return;
        setSuggestions(found);
        // The person starts with a choice, unless something is there already.
        if (input.current === document.activeElement && input.current?.value === "") setIsOpen(true);
      },
      () => {},
    );
    return () => {
      isCurrent = false;
    };
  }, [place]);

  const wanted = value.trim().toLowerCase();
  const matching = scripts.filter(({ command, does }) => `${command} ${does}`.toLowerCase().includes(wanted));
  const found = matching.length === 1 && matching[0]!.command === value.trim() ? [] : matching;
  const isShown = isOpen && found.length > 0;
  // It fades out with what it last had.
  const [last, setLast] = useState(found);
  if (isShown && (last.length !== found.length || last.some((one, index) => one !== found[index]))) setLast(found);
  const rows = isShown ? found : last;
  useLayoutEffect(() => void list.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" }), [active]);

  const open = () => {
    setActive(0);
    setIsOpen(true);
  };
  const choose = (index: number) => {
    const script = found[index];
    if (!script) return;
    setIsOpen(false);
    onScript(script.command, script.name);
  };
  const press = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step !== undefined && found.length > 0) {
      event.preventDefault();
      if (isShown) setActive((active + step + found.length) % found.length);
      else open();
    }
    if (!isShown || event.metaKey || event.ctrlKey) return;
    if (event.key === "Enter") {
      event.preventDefault();
      choose(active);
    }
    if (event.key === "Escape") {
      // Only the list, and not the whole dialog.
      event.preventDefault();
      event.stopPropagation();
      setIsOpen(false);
    }
  };

  return (
    <div className="command-input">
      <label>
        Command
        <input
          ref={input}
          autoFocus
          className="mono"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={isShown}
          aria-controls={id}
          aria-activedescendant={isShown ? `${id}-${active}` : undefined}
          placeholder={file ? "Type a command or choose a script" : "Type a command"}
          spellCheck={false}
          autoComplete="off"
          value={value}
          onChange={({ target }) => {
            onChange(target.value);
            open();
          }}
          onFocus={() => value === "" && open()}
          onClick={() => value === "" && open()}
          onBlur={() => setIsOpen(false)}
          onKeyDown={press}
        />
      </label>
      {/* Keeps the focus in the field while the list is clicked or scrolled. */}
      <div ref={list} id={id} className="scripts" role="listbox" aria-label="Scripts of this repository" hidden={!isShown} onMouseDown={(event) => event.preventDefault()}>
        <small>From {file}</small>
        {rows.map(({ name, command, does }, index) => (
          <div key={name} id={`${id}-${index}`} className="script" role="option" aria-selected={index === active} title={does} onClick={() => choose(index)}>
            <span>
              {command.slice(0, command.length - name.length)}
              <b>{command.slice(command.length - name.length)}</b>
            </span>
            <i>{saved?.some((one) => one.command === command) ? "already added" : does}</i>
          </div>
        ))}
      </div>
    </div>
  );
}
