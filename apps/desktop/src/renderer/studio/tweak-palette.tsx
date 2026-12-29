import { chooseAlternative, describeSettings, describeValue, pageTweaks, startSettings, type DesignRevision } from "@octave/contracts";
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, type PointerEvent, type RefObject } from "react";
import { Icon } from "../controls.tsx";
import { useShortcuts } from "../ui/keys.ts";
import type { InspectorRequest } from "./inspector-messages.ts";
import { readReply } from "./inspector-reply.ts";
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
  const show = useRef<HTMLButtonElement>(null);
  const isShown = !control.isHidden && !control.isOriginal(revision);
  const wasShown = useRef(isShown);
  useEffect(() => {
    // The button that had the focus went away with the palette.
    if (wasShown.current && !isShown && document.activeElement === document.body) show.current?.focus({ preventScroll: true });
    wasShown.current = isShown;
  }, [isShown]);

  if (isShown) return <Palette revision={revision} label={label} control={control} disabled={disabled} />;
  return (
    <button
      ref={show}
      type="button"
      className="outline tweaks-show"
      onClick={() => {
        control.showOriginal(revision, false);
        control.setHidden(false);
        control.setCollapsed(false);
      }}
    >
      Tweak design
    </button>
  );
}

function Palette({ revision, label, control, disabled }: Omit<PaletteProps, "frame">) {
  const { place, scroll, isCollapsed } = control;
  const palette = useRef<HTMLElement>(null);
  const groups = useRef<HTMLDivElement>(null);
  const grab = useRef<{ x: number; y: number }>(undefined);
  const groupsId = useId();
  useShortcuts(palette, [{ key: "Escape", editing: true, run: () => control.setHidden(true) }]);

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
          <span aria-hidden>⠿</span>
        </button>
        <strong>Tweaks</strong>
        <button type="button" className="quiet tweaks-fold" title={isCollapsed ? "Expand tweaks" : "Collapse tweaks"} aria-label={isCollapsed ? "Expand tweaks" : "Collapse tweaks"} aria-expanded={!isCollapsed} aria-controls={groupsId} onClick={toggle}>
          <Icon name="down" />
        </button>
        <button type="button" className="quiet" title="Hide tweaks" aria-label="Hide tweaks" onClick={() => control.setHidden(true)}>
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
      ↺
    </button>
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
        <b title={part.name}>{part.name}</b>
        {/* Always there, so that screen readers notice the result. */}
        <small role="status">
          {isCommitted && (
            <>
              <Icon name="check" /> Committed
            </>
          )}
        </small>
        {!isCommitted && (
          <>
            <button type="button" className="tweak-rethink" aria-label={isRethought ? undefined : `Rethink ${part.name}`} disabled={isOff} aria-disabled={isRethought} title="Tell the agent that this still misses the mark" onClick={() => control.send(revision, label, "rethink", part)}>
              {sending === "rethink" ? "Sending…" : isRethought ? "Rethink sent ✓" : "Rethink"}
            </button>
            <button type="button" className="tweak-commit" aria-label={`Commit ${part.name} and send`} disabled={isOff} title="Settle this part and tell the agent" onClick={() => control.send(revision, label, "commit", part)}>
              {sending === "commit" ? "Sending…" : "Commit & send"}
            </button>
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
              <div className="tweak-alternatives" role="group" aria-label={`${part.name} alternatives`} data-count={Math.min(3, part.alternatives.length)}>
                {part.alternatives.map(({ id, name }) => (
                  <button key={id} type="button" title={name} aria-pressed={settings.alternative === id} disabled={isOff} onClick={() => control.set(revision, part, (now) => chooseAlternative(part, now, id))}>
                    {name}
                  </button>
                ))}
              </div>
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
                <div className="tweak-alternatives tweak-scale">
                  {scale.map((size) => (
                    <button key={size} type="button" aria-pressed={value === size} disabled={isOff} onClick={() => setValue(size)}>
                      {describeValue(slider, size)}
                    </button>
                  ))}
                </div>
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
