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
  const pending = useWorkspaceStore(state => state.requests.find(item => item.discussionId === session.id && item.status === "pending"));
  const alert = useConflict(session.id);
  const badge = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<number>(undefined);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [submitted, setSubmitted] = useState<{ request: typeof pending; conflict: typeof alert }>();
  const [failure, setFailure] = useState<string>();
  const { request, conflict } = submitted ?? { request: pending, conflict: alert };
  const visible = !!pending || !!alert;
  const hide = () => panel.current?.hidePopover();
  const cancel = () => clearTimeout(timer.current);
  function leave() {
    if (!submitted && !panel.current?.matches(":focus-within")) {
      cancel();
      timer.current = window.setTimeout(hide, 100);
    }
  }
  function show() {
    cancel();
    if (!submitted) panel.current?.showPopover();
  }

  useLayoutEffect(() => {
    const element = panel.current;
    const trigger = badge.current;
    if (!open || !trigger || !element) return;
    function position() {
      if (!element?.matches(":popover-open") || !trigger?.isConnected) return;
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
    if (!failure) return;
    const timeout = window.setTimeout(() => setFailure(undefined), 5000);
    return () => clearTimeout(timeout);
  }, [failure]);
  useEffect(() => cancel, []);
  useEffect(() => {
    if (!visible && !failure && !submitted) setOpen(false);
  }, [visible, failure, submitted]);

  async function act(allow: boolean) {
    if (submitted || stopped || conflict?.sending) return;
    cancel();
    // The workspace can advance to another request before the answer returns.
    setSubmitted({ request, conflict });
    setFailure(undefined);
    let error: string | undefined;
    if (request) {
      const result = await window.octave.answerRequest(request.runId, request.id, allow ? "allow" : "deny").catch(() => undefined);
      if (result?.status !== "accepted") error = "Could not confirm the permission. Check the discussion.";
    } else if (conflict) {
      const result = await resolveConflict(session.id, conflict);
      if (result?.status !== "accepted") error = explainResolution(result);
    }
    const element = panel.current;
    if (error) {
      setFailure(error);
    } else if (element) {
      element.inert = true;
      element.hidePopover();
      await Promise.allSettled(element.getAnimations().map(animation => animation.finished));
      element.inert = false;
    }
    setSubmitted(undefined);
  }

  if (!visible && !failure && !submitted) return null;
  const sign = request ? "shield" : "warning";
  const disabled = stopped || !!submitted || conflict?.sending;
  const error = failure ?? (!request && conflict?.error);
  return <>
    {visible && <button className="quick-badge" ref={badge} data-permission={!!pending} aria-expanded={open} aria-controls={id}
      aria-description={session.title}
      onMouseEnter={show} onMouseLeave={leave} onFocus={show}
      onClick={() => { show(); panel.current?.querySelector<HTMLButtonElement>(".quick-tools button")?.focus(); }}
      onBlur={event => { if (!panel.current?.contains(event.relatedTarget)) hide(); }}>
      <Icon name={pending ? "shield" : "warning"} small />{pending ? "Permission" : "Conflict"}
    </button>}
    <Popover className="quick-panel" id={id} role="dialog" ref={panel}
      aria-label={request ? "Permission requested" : "Merge blocked by conflicts"}
      onBeforeToggle={event => setOpen(event.newState === "open")}
      onMouseEnter={cancel} onMouseLeave={leave}
      onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) hide(); }}>
      <div className="quick-heading"><Icon name={sign} />{request ? "Permission requested" : "Merge blocked by conflicts"}
        <button aria-label="Dismiss" onClick={hide}><Icon name="close" /></button>
      </div>
      {request ? <p>{request.title}<code>{request.detail}</code></p> : conflict &&
        <p>The agent can resolve conflicts with <strong>{branchNameOf(conflict.ref)}</strong> in the {session.title} worktree.</p>}
      {request?.outsideSandbox && <SandboxWarning />}
      {error && <p role="alert">{error}</p>}
      {(request || conflict) && <div className="quick-tools">
        {request && <Button disabled={disabled} onClick={() => act(false)}>Deny</Button>}
        <Button className="filled" isWorking={conflict?.sending} workingText={request ? undefined : "Sending"} disabled={disabled} onClick={() => act(true)}>{request ? "Allow once" : "Ask agent to resolve"}</Button>
      </div>}
    </Popover>
  </>;
}
