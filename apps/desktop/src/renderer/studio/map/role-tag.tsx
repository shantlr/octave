import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const space = 8;

/** Whether a screen is a proposal or only pictures the flow. What that means is said where somebody asks for it. */
export function RoleTag({ isContext }: { isContext: boolean }) {
  return isContext ? <ContextTag /> : <span className="role">Design</span>;
}

export function ContextTag() {
  const id = useId();
  const tag = useRef<HTMLButtonElement>(null);
  const [isShown, setIsShown] = useState(false);
  const leave = () => document.activeElement !== tag.current && setIsShown(false);
  return (
    <>
      <button ref={tag} type="button" className="role context" aria-describedby={id} onPointerEnter={() => setIsShown(true)} onPointerLeave={({ pointerType }) => pointerType !== "touch" && leave()} onFocus={() => setIsShown(true)} onBlur={() => setIsShown(false)} onClick={() => setIsShown(true)}>Context</button>
      {/* Read aloud with the tag, also while nobody sees it. */}
      {createPortal(<Tip id={id} tag={tag} isShown={isShown} onHide={() => setIsShown(false)} />, document.body)}
    </>
  );
}

function Tip({ id, tag, isShown, onHide }: { id: string; tag: React.RefObject<HTMLButtonElement | null>; isShown: boolean; onHide: () => void }) {
  const tip = useRef<HTMLDivElement>(null);
  const hide = useEffectEvent(onHide);
  // It lies outside of the map, which scales everything in it.
  useLayoutEffect(() => {
    if (!isShown) return;
    const [{ left, top, bottom, width }, own] = [tag.current!.getBoundingClientRect(), tip.current!];
    own.style.left = `${Math.max(space, Math.min(innerWidth - own.offsetWidth - space, left + (width - own.offsetWidth) / 2))}px`;
    own.style.top = `${top > own.offsetHeight + space + 4 ? top - own.offsetHeight - space : bottom + space}px`;
  }, [isShown, tag]);
  useEffect(() => {
    if (!isShown) return;
    const pressedKey = (event: KeyboardEvent) => {
      hide();
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
    };
    // The map moves beneath it, as it does with many keys.
    const moved = () => hide();
    const pressed = ({ target }: PointerEvent) => target !== tag.current && hide();
    window.addEventListener("keydown", pressedKey, true);
    window.addEventListener("wheel", moved, { capture: true, passive: true });
    window.addEventListener("resize", moved);
    window.addEventListener("pointerdown", pressed, true);
    return () => {
      window.removeEventListener("keydown", pressedKey, true);
      window.removeEventListener("wheel", moved, true);
      window.removeEventListener("resize", moved);
      window.removeEventListener("pointerdown", pressed, true);
    };
  }, [isShown, tag]);
  return <div ref={tip} id={id} className="context-tip" role="tooltip" hidden={!isShown}>This screen shows how the flow works. Nothing changes here, so no approval is needed.</div>;
}
