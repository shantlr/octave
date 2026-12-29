import { maxSetupLength, type SetupSuggestion } from "@octave/contracts";
import { useEffect, useRef, useState } from "react";
import "./setup-command.css";

interface Props {
  saved: string | undefined;
  repositories: readonly { id?: string | null; name: string }[];
  save: (command: string) => void;
}

export function SetupCommand({ saved, repositories, save }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [draft, setDraft] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const [options, setOptions] = useState(new Map<string, SetupSuggestion[]>());
  const ids = JSON.stringify(repositories.map(repo => repo.id).filter(Boolean));
  useEffect(() => {
    if (!expanded) return;
    let stale = false;
    const keys: string[] = JSON.parse(ids);
    void Promise.all(keys.map(async id => [id, await window.octave.implementations.suggestions(id).catch(() => [])] as const))
      .then(rows => { if (!stale) { setOptions(new Map(rows)); setActive(-1); } });
    return () => { stale = true; };
  }, [expanded, ids]);

  const value = draft ?? saved ?? "";
  const filter = value.trim().toLowerCase();
  const matches: SetupSuggestion[] = [];
  const groups = repositories.map(({ id, name }) => {
    if (!id) return null;
    const rows = options.get(id)?.filter(row => row.command.toLowerCase().includes(filter));
    if (!rows?.length) return null;
    return <div key={id} role="group" aria-label={name}>
      <strong title={name}>{name}</strong>
      {rows.map(row => {
        const index = matches.push(row) - 1;
        return <div key={row.command} id={"setup-option-" + index} role="option" aria-selected={index === active}
          onMouseDown={event => event.preventDefault()} onClick={() => choose(row.command)}>
          {row.command}<small>{row.script === null ? "Install dependencies" : "package.json"}</small>
        </div>;
      })}
    </div>;
  });
  const visible = open && matches.length > 0;
  useEffect(() => {
    if (visible && active >= 0) document.getElementById("setup-option-" + active)?.scrollIntoView({ block: "nearest" });
    else if (visible) {
      const list = document.getElementById("setup-list")!;
      list.scrollTop = 0;
      list.scrollIntoView({ block: "nearest" });
    }
  }, [visible, active, filter]);

  function choose(command: string) {
    input.current?.focus();
    setDraft(undefined);
    save(command);
    setOpen(false);
  }

  return <section className="project-box setup-command">
    <details onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>Setup command<small>{saved ?? "Repository defaults"}{saved === "" && "None"}</small></summary>
      <div className="setup-label">
        <label htmlFor="setup-input">Run before the agent starts <small> · Optional</small></label>
        {(value || saved === undefined) && <button type="button" className="outline" onClick={() => choose("")}>Clear</button>}
      </div>
      <input id="setup-input" role="combobox" ref={input} value={value} aria-autocomplete="list" aria-expanded={visible}
        aria-controls="setup-list" aria-describedby="setup-hint" aria-activedescendant={visible && matches[active] ? "setup-option-" + active : undefined}
        maxLength={maxSetupLength} autoComplete="off" spellCheck={false} placeholder="pnpm install"
        onFocus={() => { setOpen(true); setActive(-1); }} onClick={() => setOpen(true)}
        onBlur={() => { setOpen(false); setDraft(undefined); }}
        onChange={event => {
          const text = event.target.value;
          setDraft(text);
          save(text.trim());
          setActive(-1);
          setOpen(true);
        }}
        onKeyDown={event => {
          if (event.key === "Escape" && visible) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
          } else if (event.key === "Enter" && visible && matches[active]) {
            event.preventDefault();
            choose(matches[active].command);
          } else if (matches.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            const step = event.key === "ArrowDown" ? 1 : -1;
            setActive(!visible || active < 0 ? (step > 0 ? 0 : matches.length - 1) : (active + step + matches.length) % matches.length);
            setOpen(true);
          }
        }} />
      <div id="setup-list" role="listbox" aria-label="Suggested commands" hidden={!visible}>{groups}</div>
      <p id="setup-hint">Runs once in each new worktree before the agent starts, with your terminal permissions.
        {saved === undefined && " Saving or clearing replaces any repository-specific commands for this project."}</p>
    </details>
  </section>;
}
