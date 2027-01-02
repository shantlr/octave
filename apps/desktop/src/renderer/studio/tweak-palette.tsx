import { chooseAlternative, describeSettings, describeValue, pageTweaks, startSettings, type DesignRevision } from "@octave/contracts";
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, type PointerEvent, type RefObject } from "react";
import { Icon } from "../controls.tsx";
import { useShortcuts } from "../ui/keys.ts";
import type { InspectorRequest } from "./inspector-messages.ts";
import { readReply } from "./inspector-reply.ts";
import { Button } from "../ui/button.tsx";
import "./tweaks.css";
import type { TweaksControl, TweakView } from "./use-tweaks.ts";

interface PaletteProps {
  revision: DesignRevision;
  label: string;
  control: TweaksControl;
  frame: RefObject<HTMLIFrameElement | null>;
  disabled: boolean;
}

/** What stays free between the palette and each edge of the preview. */
const gap = 6;
const steps: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** Keeps the page as the palette says, also after it was loaded again. */
function useTweakedPage({ revision, control, frame }: PaletteProps) {
  const views = control.views(revision);
  const isOriginal = control.isOriginal(revision);
  const tweaks = pageTweaks(views.map(({ part, settings }) => ({ part, settings: isOriginal ? startSettings(part) : settings })));
  const apply = useEffectEvent(() => frame.current?.contentWindow?.postMessage({ octaveStudio: { type: "tweak", tweaks } satisfies InspectorRequest }, "*"));
  useEffect(() => apply(), [JSON.stringify(tweaks)]);
  useEffect(() => {
    const listen = ({ source, data }: MessageEvent) => {
      if (source && source === frame.current?.contentWindow && readReply(data)?.type === "ready") apply();
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, []);
}

/** The adjustable parts of a mockup, over its preview. Nothing in it reaches the agent before the person sends a part. */
export function TweakPalette(props: PaletteProps) {
  const { revision, label, control, disabled } = props;
  useTweakedPage(props);
  if (control.isHidden || control.isOriginal(revision)) return null;
  return <Palette revision={revision} label={label} control={control} disabled={disabled} />;
}

function Palette({ revision, label, control, disabled }: Omit<PaletteProps, "frame">) {
  const { place, scroll, isCollapsed } = control;
  const palette = useRef<HTMLElement>(null);
  const groups = useRef<HTMLDivElement>(null);
  const grab = useRef<{ x: number; y: number }>(undefined);
  const groupsId = useId();
  const closeButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (document.activeElement === control.launcher.current) closeButton.current?.focus({ preventScroll: true });
  }, [control.launcher]);

  function hide() {
    control.setHidden(true);
    control.launcher.current?.focus({ preventScroll: true });
  }
  useShortcuts(palette, [{ key: "Escape", editing: true, run: hide }]);

  /** The place that the person chose stays, so the palette returns to it when there is room again. */
  const put = () => {
    const { offsetWidth, offsetHeight, offsetParent, style } = palette.current!;
    if (!offsetParent) return;
    const inside = (at: number, room: number) => `${Math.max(gap, Math.min(room - gap, at))}px`;
    style.left = inside(place.current.x, offsetParent.clientWidth - offsetWidth);
    style.top = inside(place.current.y, offsetParent.clientHeight - offsetHeight);
  };
  useLayoutEffect(() => {
    put();
    const observer = new ResizeObserver(put);
    observer.observe(palette.current!);
    observer.observe(palette.current!.offsetParent!);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (!isCollapsed) groups.current!.scrollTop = scroll.current;
    put();
  }, [isCollapsed]);

  const move = ({ clientX, clientY }: PointerEvent) => {
    if (!grab.current) return;
    const { offsetParent } = palette.current!;
    const { left, top } = offsetParent!.getBoundingClientRect();
    place.current = { x: clientX - left - grab.current.x, y: clientY - top - grab.current.y };
    put();
  };
  const toggle = () => {
    // The header stays where it is, and does not fall to the lower edge.
    place.current = { ...place.current, y: palette.current!.offsetTop };
    control.setCollapsed(!isCollapsed);
  };

  return (
    <section ref={palette} className="tweaks" aria-label="Tweaks">
      <header
        title="Drag to move"
        onPointerDown={(event) => {
          if (event.button !== 0 || (event.target as Element).closest(".quiet")) return;
          const { left, top } = palette.current!.getBoundingClientRect();
          grab.current = { x: event.clientX - left, y: event.clientY - top };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={move}
        onLostPointerCapture={() => (grab.current = undefined)}
      >
        <button
          type="button"
          className="tweaks-grip"
          aria-label="Move tweaks"
          aria-description="Arrow keys move the palette"
          onKeyDown={(event) => {
            const step = steps[event.key];
            if (!step) return;
            event.preventDefault();
            const { offsetLeft, offsetTop } = palette.current!;
            place.current = { x: offsetLeft + step[0] * 16, y: offsetTop + step[1] * 16 };
            put();
          }}
        >
          <Icon name="grip" />
        </button>
        <strong>Tweaks</strong>
        <button type="button" className="quiet tweaks-fold" title={isCollapsed ? "Expand tweaks" : "Collapse tweaks"} aria-label={isCollapsed ? "Expand tweaks" : "Collapse tweaks"} aria-expanded={!isCollapsed} aria-controls={groupsId} onClick={toggle}>
          <Icon name="down" />
        </button>
        <button ref={closeButton} type="button" className="quiet" title="Hide tweaks" aria-label="Hide tweaks" onClick={hide}>
          <Icon name="close" />
        </button>
      </header>
      <div ref={groups} id={groupsId} className="tweak-parts" hidden={isCollapsed} onScroll={({ currentTarget }) => currentTarget.clientHeight > 0 && (scroll.current = currentTarget.scrollTop)}>
        {control.views(revision).map((view) => (
          <Part key={view.part.id} view={view} revision={revision} label={label} control={control} disabled={disabled} />
        ))}
      </div>
    </section>
  );
}

function Reset({ name, disabled, reset }: { name: string; disabled: boolean; reset: () => void }) {
  return (
    <button type="button" className="tweak-reset" title={`Reset ${name}`} aria-label={`Reset ${name}`} disabled={disabled} onClick={reset}>
      <Icon name="undo" />
    </button>
  );
}

interface OptionsProps<Value> {
  /** Left out where the group around it already has a name. */
  label?: string;
  options: { value: Value; name: string }[];
  value: Value | null;
  isScale?: boolean;
  disabled: boolean;
  choose: (value: Value) => void;
}

/** Side by side while every name fits, otherwise each in a row of its own. */
function Options<Value extends string | number>({ label, options, value, isScale, disabled, choose }: OptionsProps<Value>) {
  const group = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const names = JSON.stringify(options.map(({ name }) => name));
  useLayoutEffect(() => {
    const cells = [...ruler.current!.children];
    const fit = () => {
      // A folded palette has no widths. What was right before stays.
      if (!ruler.current?.clientWidth) return;
      group.current!.toggleAttribute("data-stacked", cells.some((cell) => cell.firstElementChild!.getBoundingClientRect().width > cell.getBoundingClientRect().width));
    };
    fit();
    const observer = new ResizeObserver(fit);
    // The names as well, because a larger text needs more room in the same palette.
    for (const cell of cells) [cell, cell.firstElementChild!].forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [names]);

  return (
    <div ref={group} className={`tweak-alternatives${isScale ? " tweak-scale" : ""}`} role={label && "group"} aria-label={label} data-count={Math.min(3, options.length)}>
      {/* Always side by side and never seen. Measuring here leaves the real options, their focus and the scroll position alone. */}
      <div ref={ruler} className="tweak-ruler" aria-hidden="true">
        {options.map(({ value, name }) => <span key={value}><span>{name}</span></span>)}
      </div>
      {options.map((option) => (
        <button key={option.value} type="button" aria-pressed={value === option.value} disabled={disabled} onClick={() => choose(option.value)}>
          {option.name}
        </button>
      ))}
    </div>
  );
}

function Part({ view, revision, label, control, disabled }: Omit<PaletteProps, "frame"> & { view: TweakView }) {
  const { part, settings, isCommitted, isRethought, sending, problem } = view;
  const isOff = disabled || sending !== undefined;
  const group = useRef<HTMLDivElement>(null);
  const hadFocus = useRef(false);
  useLayoutEffect(() => {
    // The controls go away once the part is settled. The keyboard goes on from here.
    if (isCommitted && hadFocus.current) group.current!.focus({ preventScroll: true });
  }, [isCommitted]);

  return (
    <div ref={group} className="tweak-part" role="group" aria-label={`${part.name} tweaks`} tabIndex={-1} onFocus={() => (hadFocus.current = true)} onBlur={({ relatedTarget }) => relatedTarget && (hadFocus.current = false)}>
      <div className="tweak-line">
        <b>{part.name}</b>
        {/* Always there, so that screen readers notice the result. */}
        <small role="status">
          {isCommitted && (
            <>
              <Icon name="check" small /> Committed
            </>
          )}
        </small>
        {!isCommitted && (
          <>
            <Button type="button" className="tweak-rethink" aria-label={isRethought ? undefined : `Rethink ${part.name}`} isWorking={sending === "rethink"} workingText="Sending" disabled={isOff} aria-disabled={isRethought} title="Tell the agent that this still misses the mark" onClick={() => control.send(revision, label, "rethink", part)}>
              {isRethought ? <>Rethink sent <Icon name="check" small /></> : "Rethink"}
            </Button>
            <Button type="button" className="tweak-commit" aria-label={`Commit ${part.name} and send`} isWorking={sending === "commit"} workingText="Sending" disabled={isOff} title="Settle this part and tell the agent" onClick={() => control.send(revision, label, "commit", part)}>
              Commit &amp; send
            </Button>
          </>
        )}
      </div>
      {isCommitted ? (
        <p>{describeSettings(part, settings)}</p>
      ) : (
        <>
          {/* Next to the button that was clicked, because the end of a part can be out of sight. */}
          {problem && <p role="alert">{problem}</p>}
          {part.alternatives.length > 0 && (
            <div className="tweak-options">
              <Options
                label={`${part.name} alternatives`}
                options={part.alternatives.map(({ id, name }) => ({ value: id, name }))}
                value={settings.alternative}
                disabled={isOff}
                choose={(id) => control.set(revision, part, (now) => chooseAlternative(part, now, id))}
              />
              <Reset name={`${part.name} alternative`} disabled={isOff || settings.alternative === part.selected} reset={() => control.set(revision, part, (now) => ({ ...now, alternative: part.selected }))} />
            </div>
          )}
          {part.sliders.map((slider) => {
            const { name, variable, min, max, step, scale } = slider;
            const value = settings.sliders[variable]!;
            const setValue = (amount: number) => control.set(revision, part, (now) => ({ ...now, sliders: { ...now.sliders, [variable]: amount } }));
            const label = `${part.name}, ${name}`;
            const reset = <Reset name={label} disabled={isOff || value === slider.value} reset={() => setValue(slider.value)} />;
            if (scale) return (
              <div key={variable} role="group" aria-label={label}>
                <div className="tweak-slider">
                  <span title={name}>{name}</span>
                  <output>{describeValue(slider, value)}</output>
                  {reset}
                </div>
                <Options isScale options={scale.map((size) => ({ value: size, name: describeValue(slider, size) }))} value={value} disabled={isOff} choose={setValue} />
              </div>
            );
            return (
              <div key={variable} className="tweak-slider">
                <span title={name}>{name}</span>
                <input
                  type="range"
                  aria-label={label}
                  aria-valuetext={describeValue(slider, value)}
                  min={min}
                  max={max}
                  step={step}
                  value={value}
                  disabled={isOff}
                  onChange={({ target }) => setValue(target.valueAsNumber)}
                />
                <output>{describeValue(slider, value)}</output>
                {reset}
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}
