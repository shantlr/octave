import { memo, useLayoutEffect, useRef, type ReactNode } from "react";
import { usePresence } from "./use-presence.ts";
import "./fold.css";

interface Props {
  id?: string;
  open: boolean;
  children: ReactNode;
}

// What arrives while it closes must neither change what is seen nor start anything new in there.
const Content = memo(function Content({ children }: Props) { return children; }, (_previous, { open }) => !open);

/** Opens, closes and follows its content with one motion, which turns around where it is. What is inside exists only until it has closed. */
export function Fold({ id, open, children }: Props) {
  const fold = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const present = usePresence(open, fold);
  // CSS cannot move from one automatic height to another, so the height is measured.
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      fold.current!.style.setProperty("--height", `${entry!.borderBoxSize[0]!.blockSize}px`);
    });
    observer.observe(content.current!);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={fold} id={id} className="fold" inert={!open}>
      <div ref={content}>{present && <Content open={open}>{children}</Content>}</div>
    </div>
  );
}

/** Scrolls to something new. Inside of a fold, its end can only be reached once the fold has grown. */
export function reveal(element: HTMLElement) {
  const show = () => element.scrollIntoView({ block: "nearest" });
  show();
  const fold = element.closest<HTMLElement>(".fold");
  if (!fold) return () => {};
  const observer = new ResizeObserver(() => {
    if (fold.inert) return observer.disconnect();
    show();
    if (fold.firstElementChild!.getBoundingClientRect().height - fold.getBoundingClientRect().height < 1) observer.disconnect();
  });
  observer.observe(fold);
  return () => observer.disconnect();
}
