import type { CommitBranch } from "@octave/contracts";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Icon } from "../controls.tsx";
import { Popover } from "../ui/popover.tsx";

const all = "All branches";

/** The browser then moves the focus while it opens the popover. Its toggle event comes later, and a quick key would still reach the button. React's `autoFocus` sets no attribute. */
const focusOnOpen = (input: HTMLInputElement | null) => input?.setAttribute("autofocus", "");

/** A button with a list that can be searched. Focus stays in the search field, and `aria-activedescendant` tells which branch the keys are on. */
export function BranchFilter({ branches, value, onChange }: { branches: CommitBranch[]; value: string | null; onChange: (branch: CommitBranch | null) => void }) {
  const id = useId();
  const popover = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [active, setActive] = useState(0);
  const words = search.trim().toLowerCase();
  // In the order on screen, for the keys as well.
  const ordered = [null, ...branches.filter(({ isRemote }) => !isRemote), ...branches.filter(({ isRemote }) => isRemote)];
  const options = ordered.filter((branch) => (branch?.name ?? all).toLowerCase().includes(words));
  const groups = [
    { label: "Local", branches: options.filter((branch) => branch?.isRemote === false) },
    { label: "Remote", branches: options.filter((branch) => branch?.isRemote) },
  ].filter((group) => group.branches.length > 0);
  // A fetch can shorten the list while it is open.
  const current = Math.min(active, options.length - 1);

  useEffect(() => {
    if (isOpen) document.getElementById(`${id}-${current}`)?.scrollIntoView({ block: "nearest" });
  }, [id, isOpen, current]);

  const choose = (branch: CommitBranch | null) => {
    popover.current!.hidePopover();
    onChange(branch);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    // By itself, a search field with text only clears it and leaves the list open.
    if (event.key === "Escape") popover.current!.hidePopover();
    else if (options.length === 0) return;
    else if (event.key === "Enter") choose(options[current]!);
    else if (event.key === "ArrowDown") setActive((current + 1) % options.length);
    else if (event.key === "ArrowUp") setActive((current - 1 + options.length) % options.length);
    else return;
    event.preventDefault();
  };

  const chosenName = branches.find(({ ref }) => ref === value)?.name ?? all;
  const renderOption = (branch: CommitBranch | null) => {
    const index = options.indexOf(branch);
    return (
      <div key={branch?.ref ?? ""} id={`${id}-${index}`} role="option" aria-selected={(branch?.ref ?? null) === value} data-active={index === current || undefined} title={branch?.name} onPointerMove={() => setActive(index)} onClick={() => choose(branch)}>
        <Icon name="check" small />
        <span>{branch?.name ?? all}</span>
      </div>
    );
  };

  return (
    <>
      <button type="button" className="branch-trigger" aria-label="Choose branch" aria-haspopup="listbox" aria-expanded={isOpen} title={chosenName} popoverTarget={id}>
        <Icon name="branch" />
        <span>{chosenName}</span>
        <Icon name="down" small />
      </button>
      <Popover
        id={id}
        ref={popover}
        className="popover branch-menu"
        aria-label="Branches"
        onBeforeToggle={(event) => {
          if (event.newState !== "open") return;
          setSearch("");
          // Without a search, the options are all of them.
          setActive(Math.max(0, ordered.findIndex((branch) => (branch?.ref ?? null) === value)));
        }}
        onToggle={(event) => setIsOpen(event.newState === "open")}
      >
        <input
          ref={focusOnOpen}
          type="search"
          role="combobox"
          aria-label="Search branches"
          aria-controls={`${id}-list`}
          aria-expanded={isOpen}
          aria-activedescendant={isOpen && options.length > 0 ? `${id}-${current}` : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder="Search branches"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
        {/* Keeps the focus in the field. */}
        <div id={`${id}-list`} role="listbox" aria-label="Branches" onMouseDown={(event) => event.preventDefault()}>
          {isOpen && options[0] === null && renderOption(null)}
          {isOpen && groups.map(({ label, branches }) => (
            <div key={label} role="group" aria-labelledby={`${id}-${label}`}>
              <div id={`${id}-${label}`} role="presentation" className="heading">{label}</div>
              {branches.map(renderOption)}
            </div>
          ))}
        </div>
        {options.length === 0 && <p role="status">No matching branches</p>}
      </Popover>
    </>
  );
}
