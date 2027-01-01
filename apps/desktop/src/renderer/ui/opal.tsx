import { useEffect, useRef } from "react";
import { useSlow } from "../use-slow.ts";
import { animateCurrent } from "./opal-current.ts";
import { usePresence } from "./use-presence.ts";
import "./opal.css";

export function Ribbons() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => animateCurrent(canvas.current!), []);
  return <canvas ref={canvas} className="opal-ribbons" aria-hidden />;
}

/** Keep this beside the content so it can fade over the answer without occupying space. */
export function Opal({ waiting, label }: { waiting: boolean; label: string }) {
  const active = useSlow(waiting);
  const layer = useRef<HTMLSpanElement>(null);
  const present = usePresence(active, layer);
  if (!present) return null;
  return <span ref={layer} className="opal" data-active={active} role={active ? "status" : undefined} aria-label={active ? label : undefined}>
    <Ribbons />
  </span>;
}
