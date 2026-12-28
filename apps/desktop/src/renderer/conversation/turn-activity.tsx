import type { Run } from "@octave/contracts";
import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Popover } from "../ui/popover.tsx";
import "./turn-activity.css";

type Actions = NonNullable<Run["activity"]>;

// Keep the same children through a reversal. With reduced motion there is nothing to wait for.
function usePresence(open: boolean, ref: RefObject<HTMLDivElement | null>) {
  const [present, setPresent] = useState(false);
  useLayoutEffect(() => {
    if (open) {
      setPresent(true);
      return;
    }
    if (!present) return;
    const animations = ref.current?.getAnimations() ?? [];
    if (!animations.length) {
      setPresent(false);
      return;
    }
    let current = true;
    void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
      if (current) setPresent(false);
    });
    return () => { current = false; };
  }, [open, present, ref]);
  return open || present;
}

export function TurnActivity({ runId, count, onHold }: { runId: string; count: number; onHold: (held: boolean, holder: string) => void }) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const present = usePresence(open, panel);
  useLayoutEffect(() => {
    if (!present) return;
    onHold(true, id);
    return () => onHold(false, id);
  }, [present, id, onHold]);

  return <>
    <button className="turn-toggle" popoverTarget={id} aria-expanded={open}>
      Activity · {count}
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12">
        <path d="M2.5 4.25 6 7.75 9.5 4.25" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
    <Popover ref={panel} id={id} className="popover turn-activity" role="dialog" aria-label="Turn activity" onBeforeToggle={({ newState }) => setOpen(newState === "open")}>
      {present && <>
        <div><strong>Turn activity</strong><button popoverTarget={id} popoverTargetAction="hide" aria-label="Close">✕</button></div>
        <ActionList runId={runId} />
      </>}
    </Popover>
  </>;
}

function ActionList({ runId }: { runId: string }) {
  const [actions, setActions] = useState<Actions | null>();
  useEffect(() => {
    void window.octave.listActivity(runId).then(setActions, () => setActions(null));
  }, [runId]);
  if (!actions) return <small>{actions === null ? "Could not load activity. Reopen to retry." : "Loading…"}</small>;
  return <ul aria-label="Tool activity">{actions.map(action => <Action key={action.id} action={action} runId={runId} />)}</ul>;
}

const outcomes = { completed: "Done", failed: "Failed", running: "Started" };

function Action({ action, runId }: { action: Actions[number]; runId: string }) {
  const [open, setOpen] = useState(false);
  const fold = useRef<HTMLDivElement>(null);
  const [detail, setDetail] = useState<string | null>();
  const present = usePresence(open, fold);
  useEffect(() => {
    if (!present) {
      setDetail(undefined);
      return;
    }
    let current = true;
    void window.octave.activityDetail(runId, action.id).then(result => {
      if (current) setDetail(result);
    }, () => { if (current) setDetail(null); });
    return () => { current = false; };
  }, [present, runId, action.id]);

  const expanded = open && detail !== undefined;
  useLayoutEffect(() => {
    const node = fold.current;
    const list = node?.closest("ul");
    if (!expanded || !node || !list) return;
    const clip = node.firstElementChild!;
    const bottom = node.getBoundingClientRect().top + clip.scrollHeight;
    const distance = Math.min(bottom - list.getBoundingClientRect().bottom, node.parentElement!.offsetTop - list.scrollTop);
    if (distance > 0) list.scrollBy({ top: distance, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }, [expanded]);

  return <li>
    <button aria-expanded={open} onClick={() => setOpen(!open)}>
      <span data-state={action.status}>{outcomes[action.status]}</span>{action.title}
    </button>
    <div ref={fold} className="turn-fold" inert={!expanded}>
      <div>{present && detail !== undefined && <pre>{detail ?? "Could not load details. Expand again to retry."}</pre>}</div>
    </div>
  </li>;
}
