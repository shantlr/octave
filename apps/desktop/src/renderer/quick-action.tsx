import { branchNameOf, type Discussion } from "@octave/contracts";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { explainResolution, resolveConflict, useConflict } from "./completion/conflicts.ts";
import { Icon } from "./controls.tsx";
import { SandboxWarning } from "./conversation/sandbox-warning.tsx";
import { useWorkspaceStore } from "./workspace.ts";
import { Popover } from "./ui/popover.tsx";
import { Button } from "./ui/button.tsx";
import "./quick-action.css";

export function QuickAction({ session, stopped }: { session: Discussion; stopped: boolean }) {
  const request = useWorkspaceStore(state => state.requests.find(item => item.discussionId === session.id && item.status === "pending"));
  const conflict = useConflict(session.id);
  const badge = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<number>(undefined);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; success: boolean }>();
  const done = feedback?.success;
  const visible = !!request || !!conflict;
  const hide = () => panel.current?.hidePopover();
  const cancel = () => clearTimeout(timer.current);
  function leave() {
    if (!done && !sending && !panel.current?.matches(":focus-within")) {
      cancel();
      timer.current = window.setTimeout(hide, 100);
    }
  }
  function show() {
    cancel();
    panel.current?.showPopover();
  }

  useLayoutEffect(() => {
    const element = panel.current;
    const trigger = badge.current;
    if (!open || !trigger || !element) return;
    function position() {
      if (!element || !trigger) return;
      const rect = trigger.getBoundingClientRect();
      const side = rect.right + element.offsetWidth + 24 < innerWidth;
      element.dataset.side = String(side);
      element.style.left = (side ? rect.right + 14 : Math.max(4, innerWidth - element.offsetWidth - 7)) + "px";
      element.style.top = Math.max(5, Math.min(innerHeight - element.offsetHeight - 6, side ? rect.top - 13 : rect.bottom + 7)) + "px";
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(element);
    window.addEventListener("resize", position);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
    };
  }, [open, visible]);

  useEffect(() => {
    if (!feedback) return;
    const timeout = window.setTimeout(() => {
      if (feedback.success || !visible) hide();
      setFeedback(undefined);
    }, feedback.success ? 1600 : 5000);
    return () => clearTimeout(timeout);
  }, [feedback, visible]);
  useEffect(() => cancel, []);
  useEffect(() => {
    if (!visible && !feedback && !sending) setOpen(false);
  }, [visible, feedback, sending]);

  async function act(allow: boolean) {
    if (sending || stopped || conflict?.sending) return;
    cancel();
    setSending(true);
    setFeedback(undefined);
    if (request) {
      const result = await window.octave.answerRequest(request.runId, request.id, allow ? "allow" : "deny").catch(() => undefined);
      const success = result?.status === "accepted";
      setFeedback({ success, text: success ? (allow ? "Allowed once" : "Permission denied") : "Could not confirm the permission. Check the discussion." });
    } else if (conflict) {
      const result = await resolveConflict(session.id, conflict);
      const success = result?.status === "accepted";
      setFeedback({ success, text: success ? "Agent asked to resolve conflicts" : explainResolution(result) });
    }
    setSending(false);
  }

  if (!visible && !feedback && !sending) return null;
  const sign = request ? "shield" : "warning";
  const disabled = stopped || sending || conflict?.sending;
  const error = feedback?.text ?? (!request && conflict?.error);
  return <>
    {visible && <button className="quick-badge" ref={badge} data-permission={!!request} aria-expanded={open} aria-controls={id}
      aria-description={session.title}
      onMouseEnter={show} onMouseLeave={leave} onFocus={show}
      onClick={() => { show(); panel.current?.querySelector<HTMLButtonElement>(".quick-tools button")?.focus(); }}
      onBlur={event => { if (!panel.current?.contains(event.relatedTarget)) hide(); }}>
      <Icon name={sign} small />{request ? "Permission" : "Conflict"}
    </button>}
    <Popover className="quick-panel" id={id} role="dialog" ref={panel}
      aria-label={request ? "Permission requested" : "Merge blocked by conflicts"}
      onBeforeToggle={event => setOpen(event.newState === "open")}
      onMouseEnter={cancel} onMouseLeave={leave}
      onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) hide(); }}>
      {done ? <strong role="status">{feedback.text}</strong> : <>
        <div className="quick-heading"><Icon name={sign} />{request ? "Permission requested" : "Merge blocked by conflicts"}
          <button aria-label="Dismiss" onClick={hide}><Icon name="close" /></button>
        </div>
        {request ? <p>{request.title}<code>{request.detail}</code></p> : conflict &&
          <p>The agent can resolve conflicts with <strong>{branchNameOf(conflict.ref)}</strong> in the {session.title} worktree.</p>}
        {request?.outsideSandbox && <SandboxWarning />}
        {error && <p role="alert">{error}</p>}
        {visible && <div className="quick-tools">
          {request && <Button disabled={disabled} onClick={() => act(false)}>Deny</Button>}
          <Button className="filled" isWorking={conflict?.sending} workingText={request ? undefined : "Sending"} disabled={disabled} onClick={() => act(true)}>{request ? "Allow once" : "Ask agent to resolve"}</Button>
        </div>}
      </>}
    </Popover>
  </>;
}
