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
  const options = [null, ...branches].filter((branch) => (branch?.name ?? all).toLowerCase().includes(words));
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
    if (event.nativeEvent.isComposing || options.length === 0) return;
    if (event.key === "Enter") choose(options[current]!);
    else if (event.key === "ArrowDown") setActive((current + 1) % options.length);
    else if (event.key === "ArrowUp") setActive((current - 1 + options.length) % options.length);
    else return;
    event.preventDefault();
  };

  return (
    <>
      <button type="button" className="branch-trigger" aria-label="Choose branch" aria-haspopup="listbox" aria-expanded={isOpen} popoverTarget={id}>
        <span>{branches.find(({ ref }) => ref === value)?.name ?? all}</span>
        <Icon name="down" />
      </button>
      <Popover
        id={id}
        ref={popover}
        className="popover branch-menu"
        aria-label="Branches"
        onBeforeToggle={(event) => {
          if (event.newState !== "open") return;
          setSearch("");
          setActive(0);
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
          {isOpen && options.map((branch, index) => {
            const isChosen = (branch?.ref ?? null) === value;
            return (
              <div key={branch?.ref ?? ""} id={`${id}-${index}`} role="option" aria-selected={isChosen} data-active={index === current || undefined} title={branch?.name} onClick={() => choose(branch)}>
                <span>{branch?.name ?? all}</span>
                <small>{isChosen ? "✓" : branch && (branch.isRemote ? "Remote" : "Local")}</small>
              </div>
            );
          })}
        </div>
        {options.length === 0 && <p role="status">No matching branches</p>}
      </Popover>
    </>
  );
}
