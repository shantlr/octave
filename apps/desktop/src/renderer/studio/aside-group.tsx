import type { DesignRevision } from "@octave/contracts";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode } from "react";
import { Icon } from "../controls.tsx";
import { Popover } from "../ui/popover.tsx";

/** Long enough to move the pointer from the button into the popup. */
const leaveTime = 160;
/** From the row to the popup, and from the popup to the edges of the pane. */
const [gap, inset] = [8, 6];

interface Props {
  versions: DesignRevision[];
  label: (version: DesignRevision) => string;
  /** Closes the popup itself. */
  onOpen: (version: DesignRevision) => void;
  children: (version: DesignRevision, open: () => void) => ReactNode;
}

/** Neighboring versions that are set aside, in the place of one. A look closes by itself, and a click keeps it open. */
export function AsideGroup({ versions, label, onOpen, children }: Props) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const timer = useRef<number>(undefined);
  /** The focus comes back from the popup, which must not open it again. */
  const isReturning = useRef(false);
  const [state, setState] = useState<"closed" | "peek" | "pinned">("closed");
  const isOpen = state !== "closed";

  const place = () => {
    const [own, box] = [button.current!, popup.current!];
    const [at, row, pane] = [own, own.closest("nav")!, own.closest("aside")!].map((element) => element.getBoundingClientRect()) as [DOMRect, DOMRect, DOMRect];
    // The row scrolls, and its end is as far as the tip can follow.
    const middle = Math.max(row.left, Math.min(at.left + at.width / 2, row.right));
    const left = Math.max(pane.left + inset, Math.min(middle - box.offsetWidth / 2, pane.right - box.offsetWidth - inset));
    box.style.left = `${left}px`;
    box.style.bottom = `${window.innerHeight - row.top + gap}px`;
    box.style.setProperty("--tip", `${middle - left}px`);
    box.style.setProperty("--room", `${row.top - gap - inset}px`);
  };
  const show = (next: "peek" | "pinned") => {
    clearTimeout(timer.current);
    // Passing by never closes what someone opened on purpose.
    if (next === "peek" && document.querySelector(":popover-open:not([data-state=peek])")) return;
    popup.current!.showPopover();
    place();
    setState(next);
  };
  const hide = () => popup.current?.hidePopover();
  const leave = () => {
    clearTimeout(timer.current);
    if (state === "pinned") return;
    timer.current = window.setTimeout(() => {
      if (!popup.current?.matches(":hover, :focus-within") && !button.current?.matches(":focus-visible")) hide();
    }, leaveTime);
  };
  const leaveFocus = ({ relatedTarget }: FocusEvent) => {
    if (relatedTarget && relatedTarget !== button.current && !popup.current!.contains(relatedTarget)) hide();
  };

  useEffect(() => () => clearTimeout(timer.current), []);
  useLayoutEffect(() => {
    if (!isOpen) return;
    place();
    const row = button.current!.closest("nav")!;
    const observer = new ResizeObserver(place);
    for (const element of [row, row.closest("aside")!, popup.current!]) observer.observe(element);
    row.addEventListener("scroll", place);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      row.removeEventListener("scroll", place);
      window.removeEventListener("resize", place);
    };
  }, [isOpen, versions.length]);

  return (
    <>
      <button
        ref={button}
        type="button"
        className="aside-group"
        aria-label={`${versions.length} set aside, ${label(versions[0]!)} through ${label(versions.at(-1)!)}`}
        aria-expanded={isOpen}
        aria-controls={id}
        popoverTarget={id}
        onPointerEnter={({ pointerType, buttons }) => { if (pointerType === "mouse" && !buttons && !isOpen) show("peek"); else clearTimeout(timer.current); }}
        onPointerLeave={leave}
        onFocus={() => { if (!isReturning.current && !isOpen) show("peek"); }}
        onBlur={leaveFocus}
        onClick={(event) => {
          // The browser would close what the pointer has just opened.
          event.preventDefault();
          if (state === "pinned") return hide();
          show("pinned");
          if (!event.detail) popup.current!.querySelector("button")!.focus();
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowUp" || !isOpen) return;
          event.preventDefault();
          popup.current!.querySelector("button")!.focus();
        }}
      >
        <Icon name="more" />
      </button>
      <Popover
        id={id}
        ref={popup}
        className="popover aside-popup"
        role="group"
        aria-labelledby={`${id}-heading`}
        data-state={state}
        onPointerEnter={() => clearTimeout(timer.current)}
        onPointerLeave={leave}
        onBlur={leaveFocus}
        onBeforeToggle={({ newState, currentTarget }) => {
          if (newState === "open") return;
          clearTimeout(timer.current);
          setState("closed");
          if (!currentTarget.contains(document.activeElement)) return;
          isReturning.current = true;
          button.current!.focus();
          isReturning.current = false;
        }}
      >
        <strong id={`${id}-heading`}>{versions.length} set aside</strong>
        <div style={{ gridTemplateColumns: `repeat(${Math.min(versions.length, 4)}, 48px)` }}>
          {versions.map((version) => children(version, () => { hide(); onOpen(version); }))}
        </div>
      </Popover>
    </>
  );
}
