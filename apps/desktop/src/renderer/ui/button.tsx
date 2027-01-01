import { useContext, useImperativeHandle, useLayoutEffect, useRef, useState, type ComponentProps, type MouseEvent, type ReactNode, type Ref } from "react";
import { useSlow } from "../use-slow.ts";
import { BorderLight } from "./border-light.tsx";
import "./button.css";
import { FormWork } from "./form.tsx";
import { useWork } from "./work.ts";

export interface ButtonProps extends Omit<ComponentProps<"button">, "ref" | "onClick"> {
  ref?: Ref<HTMLButtonElement> | undefined;
  /** Return the promise of what it starts. Until that ends, the button is off and shows the light. */
  onClick?: ((event: MouseEvent<HTMLButtonElement>) => unknown) | undefined;
  /** For work that goes on after the click, or that was started elsewhere. */
  isWorking?: boolean | undefined;
  /** Takes the place of the content while it waits. The light says that it goes on, so it ends without "…". */
  workingText?: ReactNode;
  /** The longest text that takes the place of the content, where that is not a `workingText` of plain words. */
  room?: string | undefined;
  /** Shows the light and the text at once, also when the answer comes fast. */
  isInstant?: boolean;
}

/** Any button. When its click starts work that is waited for, it turns itself off at once and shows the light when that takes a moment. */
export function Button({ ref, onClick, isWorking = false, workingText, room = typeof workingText === "string" ? workingText : undefined, isInstant = false, disabled, children, ...props }: ButtonProps) {
  const button = useRef<HTMLButtonElement>(null);
  useImperativeHandle(ref, () => button.current!, []);
  const { isRunning, start } = useWork();
  const isSubmitting = useContext(FormWork) && props.type !== "button" && props.type !== "reset";
  const isWaiting = isRunning || isSubmitting || isWorking;
  const isSlow = useSlow(isWaiting);
  const isLit = isWaiting && (isInstant || isSlow);
  // Its words stay as they were at the start, whatever changes around it meanwhile. So it keeps its size.
  const idle = useRef(children);
  if (!isWaiting) idle.current = children;
  // It stays for its fade, and for the next time.
  const [hasLight, setHasLight] = useState(false);
  if (isLit && !hasLight) setHasLight(true);
  const light = useRef<HTMLSpanElement>(null);
  const [isOutlined, setIsOutlined] = useState(false);
  useLayoutEffect(() => {
    if (!isLit) return;
    const { borderTopWidth, borderTopLeftRadius, height } = getComputedStyle(button.current!);
    const half = parseFloat(height) / 2;
    const radius = borderTopLeftRadius.endsWith("%") ? half : Math.min(parseFloat(borderTopLeftRadius), half);
    setIsOutlined(parseFloat(borderTopWidth) > 0);
    light.current!.style.setProperty("--edge", borderTopWidth || "0px");
    light.current!.style.setProperty("--radius", `${radius || 0}px`);
  }, [isLit]);

  // A button that turns off loses the focus. It gets it back, unless the person has gone on elsewhere.
  const hadFocus = useRef(false);
  useLayoutEffect(() => {
    if (isWaiting) return;
    if (hadFocus.current && document.activeElement === document.body) button.current!.focus({ preventScroll: true });
    hadFocus.current = false;
  }, [isWaiting]);

  return (
    <button
      {...props}
      ref={button}
      disabled={disabled || isWaiting}
      aria-busy={isWaiting || undefined}
      data-lit={isLit || undefined}
      data-outlined={(isLit && isOutlined) || undefined}
      onClick={onClick && ((event) => {
        hadFocus.current = document.activeElement === event.currentTarget;
        start(() => onClick(event));
      })}
    >
      {workingText === undefined ? idle.current : (
        <span className="button-label" data-room={room}>
          <span data-hidden={isLit}>{idle.current}</span>
          {isLit && <span>{workingText}</span>}
        </span>
      )}
      {hasLight && <span ref={light} className="button-light"><BorderLight /></span>}
    </button>
  );
}
