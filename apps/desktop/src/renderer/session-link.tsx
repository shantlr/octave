import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Discussion } from "@octave/contracts";
import { createPortal } from "react-dom";
import { wordsOf } from "./review/message-text.tsx";
import { useWorkspaceStore } from "./workspace.ts";
import "./session-link.css";

// Only one link can own the preview, including during the delay crossing the gap.
let dismissCurrent: (() => void) | undefined;

/** The session in the pane beside the discussion. Its links are marked. */
export const PreviewedSession = createContext<string | undefined>(undefined);

/** Back to the link without its tooltip, which would say again what was just read. */
export function returnToLink(link: HTMLElement) {
  link.focus({ preventScroll: true });
  dismissCurrent?.();
}

export function SessionLink({ id, open, children }: { id: string; open: (id: string) => void; children: ReactNode }) {
  const link = useRef<HTMLAnchorElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const description = useId();
  const timer = useRef<number | undefined>(undefined);
  const [visible, setVisible] = useState(false);
  const session = useWorkspaceStore(state => state.workspace?.discussions.find(item => item.id === id));
  const isPreviewed = useContext(PreviewedSession) === id;
  const [hide] = useState(() => function dismiss() {
    window.clearTimeout(timer.current);
    if (dismissCurrent === dismiss) dismissCurrent = undefined;
    setVisible(false);
  });

  function show(delay = 0) {
    if (dismissCurrent !== hide) dismissCurrent?.();
    dismissCurrent = hide;
    window.clearTimeout(timer.current);
    if (delay) timer.current = window.setTimeout(() => setVisible(true), delay);
    else setVisible(true);
  }

  function leave() {
    window.clearTimeout(timer.current);
    if (link.current === document.activeElement) return;
    timer.current = window.setTimeout(hide, 180);
  }

  useEffect(() => () => {
    window.clearTimeout(timer.current);
    if (dismissCurrent === hide) dismissCurrent = undefined;
  }, [hide]);

  useLayoutEffect(() => {
    if (!visible) return;
    const card = tip.current!;
    const anchor = link.current!;
    const place = () => {
      const rect = anchor.getClientRects()[0];
      if (!rect) return hide();
      const { offsetWidth: width, offsetHeight: height } = card;
      const top = rect.top > height + 13 ? rect.top - height - 7 : rect.bottom + 7;
      card.style.left = Math.max(10, Math.min(innerWidth - width - 10, rect.left + (rect.width - width) / 2)) + "px";
      card.style.top = Math.max(6, Math.min(innerHeight - height - 6, top)) + "px";
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        hide();
      }
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(card);
    window.addEventListener("resize", place);
    window.addEventListener("keydown", escape, true);
    window.addEventListener("scroll", hide, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("scroll", hide, true);
    };
  }, [visible, hide]);

  return <>
    <a ref={link} href={`#session-${id}`} draggable={false} data-previewed={isPreviewed || undefined} aria-describedby={visible ? description : undefined}
      onMouseEnter={() => {
        // Layout changes can fire mouseenter beneath a stationary pointer after Tab.
        if (!document.activeElement?.matches("a:focus-visible")) show(300);
      }}
      onMouseMove={() => {
        if (dismissCurrent !== hide && document.activeElement?.matches("a:focus-visible")) show(300);
      }}
      onMouseLeave={leave}
      onFocus={() => show()}
      onBlur={() => {
        if (!link.current?.matches(":hover") && !tip.current?.matches(":hover")) hide();
      }}
      onClick={event => {
        event.preventDefault();
        if (!session) return show();
        hide();
        open(id);
      }}>{children}</a>
    {visible && createPortal(
      <div className="session-preview" role="tooltip" id={description} ref={tip}
        onMouseEnter={() => window.clearTimeout(timer.current)} onMouseLeave={leave}>
        {session ? <>
          <SessionKind session={session} />
          <b>{session.title}</b>
          <FirstPrompt id={id} />
        </> : "Session unavailable"}
      </div>, document.body)}
  </>;
}

export function SessionKind({ session }: { session: Discussion }) {
  const implementation = useWorkspaceStore(state => state.workspace?.implementations.some(item => item.discussionId === session.id));
  return <>
    <span>{implementation ? "Implementation" : session.focus ? "Thread" : "Brainstorm"} session</span>
    {session.closedAt !== null && <> <span className="closed">Closed</span></>}
  </>;
}

function FirstPrompt({ id }: { id: string }) {
  const [text, setText] = useState("");
  useEffect(() => {
    let current = true;
    window.octave.getFirstPrompt(id).then(prompt => {
      if (current && prompt) setText(wordsOf(prompt).trim());
    }).catch(() => {
      // The title and status still identify the session if history is unreadable.
    });
    return () => { current = false; };
  }, [id]);
  return text ? <section><span>First prompt</span><q>{text}</q></section> : null;
}
