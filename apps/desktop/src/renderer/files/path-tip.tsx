import type { PathPlace } from "@octave/contracts";
import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type HTMLAttributes, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { nameOf } from "../file-tree/tree.ts";
import { useShortcuts } from "../ui/keys.ts";
import { Button } from "../ui/button.tsx";
import "./path-tip.css";

/** Long enough that a pointer on its way elsewhere opens nothing. In milliseconds. */
const openTime = 250;
/** For the pointer to get from the path to the buttons. */
const leaveTime = 220;
/** Between the path and the tooltip, and between the tooltip and the edge of the window. */
const gap = 6;
const edge = 12;

interface Link {
  element: HTMLElement;
  /** As the agent wrote it, without a line number. */
  path: string;
  line: number | undefined;
}

interface Tip extends Link {
  /** Undefined when nobody could look. */
  place: PathPlace | undefined;
  /** Then the way to the buttons is shown. */
  isFromKeyboard: boolean;
}

interface TipActions {
  enter: (link: Link, isFromKeyboard?: boolean) => void;
  leave: () => void;
  /** Goes to the first button. False while this path has no tooltip. */
  focus: (element: Element) => boolean;
  close: () => void;
  /** The path is not on the page any more. */
  gone: (element: Element) => void;
}

const Tips = createContext<(TipActions & { id: string }) | null>(null);

/** Everything that a path in the transcript needs for its tooltip. Outside of `PathTips`, it only gets a title. */
export function usePathTip(path: string, line?: number): HTMLAttributes<HTMLElement> {
  const tips = useContext(Tips);
  const entered = useRef<HTMLElement>(undefined);
  useEffect(() => () => { if (entered.current) tips?.gone(entered.current); }, [tips]);
  if (!tips) return { title: path };
  const enter = (element: HTMLElement, isFromKeyboard?: boolean) => {
    entered.current = element;
    tips.enter({ element, path, line }, isFromKeyboard);
  };
  return {
    "aria-describedby": tips.id,
    onPointerEnter: ({ currentTarget, pointerType, buttons }: PointerEvent<HTMLElement>) => { if (pointerType === "mouse" && !buttons) enter(currentTarget); },
    onPointerLeave: tips.leave,
    onFocus: ({ currentTarget }: FocusEvent<HTMLElement>) => { if (currentTarget.matches(":focus-visible")) enter(currentTarget, true); },
    onBlur: tips.leave,
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => { if (event.key === "ArrowDown" && tips.focus(event.currentTarget)) event.preventDefault(); },
    // The click opens the file, so its tooltip has done its work.
    onClickCapture: tips.close,
  };
}

/** One tooltip for all paths inside. Where a path leads is only looked up once somebody points at it, and its content is never read. */
export function PathTips({ discussionId, children }: { discussionId: string; children: ReactNode }) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const timer = useRef(0);
  const isReturning = useRef(false);
  /** What the pointer or the focus is on, also before its tooltip is there. */
  const wanted = useRef<Link>(undefined);
  const [tip, setTip] = useState<Tip>();

  const close = () => {
    clearTimeout(timer.current);
    wanted.current = undefined;
    setTip(undefined);
  };
  const returnFocus = () => {
    if (!box.current?.contains(document.activeElement)) return;
    isReturning.current = true;
    tip?.element.focus({ preventScroll: true });
    isReturning.current = false;
  };
  const dismiss = () => {
    returnFocus();
    close();
  };
  const leave = () => {
    clearTimeout(timer.current);
    if (!tip) return close();
    timer.current = window.setTimeout(() => {
      // A button that was clicked keeps the focus, but only the keyboard still needs the tooltip then.
      if (!box.current?.matches(":hover, :has(:focus-visible)") && !tip.element.matches(":hover, :focus-visible")) dismiss();
    }, leaveTime);
  };
  const actions: TipActions = {
    close,
    leave,
    gone: (element) => { if (wanted.current?.element === element) close(); },
    focus(element) {
      if (tip?.element !== element) return false;
      box.current!.querySelector("button")!.focus();
      return true;
    },
    enter(link, isFromKeyboard = false) {
      if (isReturning.current) return;
      clearTimeout(timer.current);
      if (tip?.element === link.element) return;
      setTip(undefined);
      wanted.current = link;
      const looked = window.octave.review.locate(discussionId, link.path).catch(() => undefined);
      timer.current = window.setTimeout(() => void looked.then((place) => {
        if (wanted.current === link) setTip({ ...link, place, isFromKeyboard });
      }), isFromKeyboard ? 0 : openTime);
    },
  };
  const latest = useRef(actions);
  useLayoutEffect(() => { latest.current = actions; });
  // Stays the same, so an open tooltip renders none of the links again.
  const control = useMemo(() => ({
    id,
    enter: (link: Link, isFromKeyboard?: boolean) => latest.current.enter(link, isFromKeyboard),
    leave: () => latest.current.leave(),
    focus: (element: Element) => latest.current.focus(element),
    close: () => latest.current.close(),
    gone: (element: Element) => latest.current.gone(element),
  }), [id]);
  useEffect(() => () => latest.current.close(), [discussionId]);

  return (
    <Tips value={control}>
      {children}
      {tip && createPortal(<Tooltip key={tip.path} id={id} box={box} tip={tip} discussionId={discussionId} onEnter={() => clearTimeout(timer.current)} onLeave={leave} onReturn={returnFocus} onDismiss={dismiss} />, document.body)}
    </Tips>
  );
}

interface TooltipProps {
  id: string;
  box: RefObject<HTMLDivElement | null>;
  tip: Tip;
  discussionId: string;
  onEnter: () => void;
  onLeave: () => void;
  onReturn: () => void;
  onDismiss: () => void;
}

function Tooltip({ id, box, tip, discussionId, onEnter, onLeave, onReturn, onDismiss }: TooltipProps) {
  const { element, path, line, place, isFromKeyboard } = tip;
  const [problem, setProblem] = useState("");
  const [copied, setCopied] = useState("Copy path");
  useShortcuts("interaction", [{ key: "Escape", editing: true, run: onDismiss }]);

  const position = () => {
    const lines = element.getClientRects();
    const [first, last] = [lines[0], lines[lines.length - 1]];
    if (!first || !last) return;
    const { width, height } = box.current!.getBoundingClientRect();
    const above = first.top - height - gap;
    const fits = above > 8;
    const { style } = box.current!;
    style.top = `${fits ? above : Math.min(last.bottom + gap, window.innerHeight - height - edge)}px`;
    style.left = `${Math.max(edge, Math.min((fits ? first : last).left, window.innerWidth - width - edge))}px`;
  };
  useLayoutEffect(position, [problem, copied]);
  useEffect(() => {
    // The path moves away from the pointer. Somebody who is at the buttons keeps them.
    const follow = (event: Event) => {
      if (event.type === "scroll" && !(event.target as Node).contains(element)) return;
      if (box.current!.matches(":focus-within")) position();
      else onDismiss();
    };
    window.addEventListener("scroll", follow, true);
    window.addEventListener("resize", follow);
    return () => {
      window.removeEventListener("scroll", follow, true);
      window.removeEventListener("resize", follow);
    };
  });

  const isFound = place?.status === "found";
  const shown = isFound ? place.shown : path;
  const isFolder = (isFound && place.kind === "folder") || /.\/$/.test(shown);
  const name = nameOf(shown.replace(/(?<=.)\/$/, ""));
  const start = shown.slice(0, shown.lastIndexOf(name));

  const reveal = async () => {
    const result = await window.octave.sessionFile({ type: "review.preview", discussionId, path }, "reveal").catch(() => ({ error: "Finder could not be opened." }));
    if ("error" in result) setProblem(result.error);
    else onDismiss();
  };
  const copy = () => window.octave.copyText(isFound ? place.path : path).then(() => setCopied("Copied"), () => setCopied("Not copied"));
  const moveFocus = (event: KeyboardEvent<HTMLElement>) => {
    const buttons = [...event.currentTarget.querySelectorAll("button")];
    const isBack = event.shiftKey ? event.target === buttons[0] : false;
    // From the path, the browser goes on to what comes after it.
    if (event.key === "Tab" && (isBack || (!event.shiftKey && event.target === buttons.at(-1)))) onReturn();
    else if (event.key === "ArrowUp") onReturn();
    else return;
    if (isBack || event.key === "ArrowUp") event.preventDefault();
  };

  const hint = problem || hintOf(place);
  return (
    <div ref={box} id={id} className="path-tip" role="group" aria-label="File location" onPointerEnter={onEnter} onPointerLeave={onLeave} onBlur={onLeave} onKeyDown={moveFocus}>
      <div className="where"><span>{start}</span><b>{name}{isFolder && "/"}</b>{line !== undefined && <span> · line {line}</span>}</div>
      {hint && <div className="hint" role={problem ? "alert" : undefined}>{hint}</div>}
      <div className="actions">
        {isFound && <Button type="button" onClick={reveal}>Show in Finder</Button>}
        <button type="button" onClick={() => void copy()}>{copied}</button>
        {isFromKeyboard && <kbd title="Press ↓ for the buttons">↓</kbd>}
      </div>
    </div>
  );
}

function hintOf(place: PathPlace | undefined) {
  switch (place?.status) {
    case "found": return place.isOutside ? "Outside this project" : undefined;
    case "missing": return "Nothing found at this path.";
    case "ambiguous": return "Several repositories have this path.";
    case "remote": return "On the remote runner";
    default: return undefined;
  }
}
