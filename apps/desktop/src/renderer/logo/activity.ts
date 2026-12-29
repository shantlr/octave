import type { Run } from "@octave/contracts";
import { useWorkspaceStore } from "../workspace.ts";
import { showsDiscussion, visibleThread, type WorkspaceState } from "../workspace-state.ts";
import { animateLogo, type Mode, type Pose } from "./motion.ts";

function discussion(state: WorkspaceState) {
  const id = showsDiscussion(state) && !state.coreStopped ? visibleThread(state) : undefined;
  const run = id ? state.runs.findLast((item) => item.discussionId === id) : undefined;
  const waiting = run?.status === "waiting" || state.requests.some((item) => item.discussionId === id && item.status === "pending");
  const status = waiting ? "waiting" : run?.outage && run.outage.state !== "slow" ? "offline" : run?.status;
  return { id, run, status, update: id && state.transcripts.get(id) };
}

// Only a new result for a sequential retry of the same check counts.
export function recovered(previous: Run["checks"], checks: Run["checks"]) {
  return checks?.some((check) => {
    if (!check.command || check.exitCode !== 0 || !check.ended || previous?.some((old) => old.id === check.id && old.ended)) return false;
    const prior = checks.findLast((other) => other.command === check.command && other.started < check.started);
    return prior?.ended !== undefined && prior.ended <= check.started && (prior.exitCode ?? 0) > 0;
  });
}

export function watchActivity(root: HTMLButtonElement) {
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const logo = animateLogo(root, motion);
  const events = new AbortController();
  const { signal } = events;
  let pose: Pose = "idle";
  let mode: Mode = "standard";
  let timer = 0,
    hover = 0,
    quiet = 0,
    heat = 0,
    lift = 0;
  let nextWave = 0,
    nextGlance = 0,
    scrollStart = 0,
    lastScroll = -Infinity;

  function show(next: Pose, expression: Mode = "standard") {
    clearTimeout(timer);
    clearTimeout(hover);
    clearTimeout(lift);
    root.classList.toggle("lift", next === "finished" && !motion.matches);
    if (next === "finished") lift = window.setTimeout(() => root.classList.remove("lift"), 370);
    pose = next;
    mode = expression;
    logo.show(next, expression);
  }

  function rest() {
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      show("calm");
      timer = window.setTimeout(() => show("sleep-moon"), 60000);
    }, 60000);
  }
  function idle() {
    show("idle");
    rest();
  }
  function briefly(next: Pose, duration: number) {
    show(next);
    timer = window.setTimeout(idle, duration);
  }
  function reaction(expression: Mode, duration: number) {
    if (motion.matches || pose !== "working" || mode !== "standard" || root.classList.contains("cooling")) return;
    show("working", expression);
    timer = window.setTimeout(() => show("working"), duration);
  }
  function restartQuiet() {
    clearTimeout(quiet);
    quiet = window.setTimeout(() => {
      if (Math.random() < 0.5) reaction("thought", 6500);
    }, 120000);
  }

  let previous: ReturnType<typeof discussion> | undefined;
  function sync(state: WorkspaceState) {
    const before = previous;
    const now = discussion(state);
    previous = now;
    const { run, status } = now;
    const same = before && before.id === now.id && before.run?.id === run?.id;
    if (!same || status !== before.status) {
      clearTimeout(quiet);
      clearTimeout(heat);
      if (status === "streaming") {
        show("working");
        restartQuiet();
        heat = window.setTimeout(() => {
          if (Math.random() < 0.5) reaction("overheating", 4500);
        }, 600000);
      } else if (status === "waiting") show("waiting");
      else if (status === "failed") show("interrupted");
      else if (same && status === "completed" && (before.status === "streaming" || before.status === "waiting")) briefly("finished", 3000);
      else idle();
      return;
    }
    if (status !== "streaming" || !run) return;
    const tool = run.activity?.[0];
    const last = before.run?.activity?.[0];
    const changed = tool?.id !== last?.id || tool?.status !== last?.status;
    if (run === before.run && now.update === before.update) return;
    const updatedCheck =
      run !== before.run &&
      run.checks?.some((check, index) => {
        const prior = before.run?.checks?.[index];
        return check.id !== prior?.id || check.ended !== prior.ended || check.output.length !== prior.output.length;
      });
    if (now.update !== before.update || changed || updatedCheck) {
      restartQuiet();
      if (mode === "thought") show("working");
    }
    if (updatedCheck && recovered(before.run?.checks, run.checks)) reaction("eureka", 1550);
    else if (changed && last?.status === "failed" && tool) reaction("skeptical", 4500);
  }
  sync(useWorkspaceStore.getState());
  const unsubscribe = useWorkspaceStore.subscribe((state, last) => {
    if (
      state.runs !== last.runs ||
      state.requests !== last.requests ||
      state.transcripts !== last.transcripts ||
      state.selectedId !== last.selectedId ||
      state.tabs !== last.tabs ||
      state.workspace !== last.workspace ||
      showsDiscussion(state) !== showsDiscussion(last) ||
      state.coreStopped !== last.coreStopped
    )
      sync(state);
  });

  function activity(event: Event) {
    if (pose === "idle") rest();
    else if (
      event.type !== "pointermove" &&
      (pose === "calm" || pose === "sleep-moon") &&
      event.target instanceof Node &&
      !root.contains(event.target)
    )
      idle();
  }
  for (const name of ["pointerdown", "keydown", "pointermove"]) document.addEventListener(name, activity, { signal, capture: true });
  function follow(event: Event) {
    const field = event.target;
    if (!(field instanceof HTMLTextAreaElement) || !field.matches(".composer textarea") || pose === "working") return;
    if (event.type !== "input" && !field.textLength) return;
    const p = (field.selectionDirection === "backward" ? field.selectionStart : field.selectionEnd) / Math.max(14, field.textLength);
    const side = 2 * p - 1;
    show("curious");
    if (!motion.matches) logo.pose(side * 79, -35 + 26 * Math.cos(p * Math.PI * 2), side * 8, side * 90, 44, side * -94, side * 94);
    timer = window.setTimeout(() => {
      if (!motion.matches) logo.pose(side * 57, 12, side * 4, side * 80, 65, 28, -28);
      timer = window.setTimeout(idle, 1450);
    }, 540);
  }
  document.addEventListener("input", follow, { signal });
  document.addEventListener("selectionchange", follow, { signal, capture: true });
  root.addEventListener(
    "click",
    () => {
      if (pose === "calm" || pose === "sleep-moon") {
        if (motion.matches) return idle();
        show("waking");
        timer = window.setTimeout(() => {
          show("stretching");
          timer = window.setTimeout(() => {
            show("blinking");
            timer = window.setTimeout(idle, 165);
          }, 420);
        }, 200);
      } else if (pose === "idle" || pose === "waving") {
        briefly("curious", 2600);
        if (!motion.matches) logo.pose(0, -12, 4, 15, 12, 0, 0);
      }
    },
    { signal },
  );
  root.addEventListener(
    "pointerenter",
    (event) => {
      if (event.pointerType === "touch" || pose !== "idle") return;
      hover = window.setTimeout(() => {
        if (!motion.matches && performance.now() >= nextWave) {
          nextWave = performance.now() + 60000;
          briefly("waving", 2070);
        }
      }, 400);
    },
    { signal },
  );
  root.addEventListener("pointerleave", () => clearTimeout(hover), { signal });
  window.addEventListener(
    "wheel",
    (event) => {
      if (event.ctrlKey || !event.deltaY) return;
      activity(event);
      if (pose !== "idle" || motion.matches) return;
      const now = performance.now();
      if (now - lastScroll > 350) scrollStart = now;
      lastScroll = now;
      if (now - scrollStart >= 900 && now >= nextGlance) {
        nextGlance = now + 30000;
        briefly("reading", 850);
      }
    },
    { signal, passive: true },
  );
  motion.addEventListener(
    "change",
    () => {
      if (pose === "working") show("working");
      else if (pose === "waiting" || pose === "interrupted") show(pose);
      else idle();
    },
    { signal },
  );
  return () => {
    unsubscribe();
    events.abort();
    logo.stop();
    for (const id of [timer, hover, quiet, heat, lift]) clearTimeout(id);
  };
}
