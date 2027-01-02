import { parseCircled, parseTarget, targetLimits } from "@octave/contracts";
import type { Box, InspectorReply, Place } from "./inspector-messages.ts";

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function readBox(value: unknown): Box | undefined {
  const { x, y, width, height } = (value ?? {}) as Record<string, unknown>;
  return isNumber(x) && isNumber(y) && isNumber(width) && isNumber(height) ? { x, y, width, height } : undefined;
}

/** What came out of a frame, or undefined. The scripts of the page can send the same messages, so nothing is taken as it is. */
export function readReply(data: unknown): InspectorReply | undefined {
  const message = (data as { octaveStudio?: Record<string, unknown> } | null | undefined)?.octaveStudio;
  if (typeof message !== "object" || message === null) return undefined;
  switch (message["type"]) {
    case "ready":
    case "toggle":
      return { type: message["type"] };
    case "goes-to": {
      const { screen } = message;
      return typeof screen === "string" && /^[\w-]{1,120}$/.test(screen) ? { type: "goes-to", screen } : undefined;
    }
    case "circled": {
      const requestId = message["requestId"];
      const parts = parseCircled(message["parts"]);
      return typeof requestId === "string" && parts ? { type: "circled", requestId, parts } : undefined;
    }
    case "picked": {
      const requestId = message["requestId"];
      if (typeof requestId !== "string") return undefined;
      const target = parseTarget(message["target"]);
      return { type: "picked", requestId, target: target ?? null };
    }
    case "selected": {
      const { trail } = message;
      const box = readBox(message["box"]);
      const isTrail = Array.isArray(trail) && trail.length > 0 && trail.length <= targetLimits.trail && trail.every((name) => typeof name === "string" && name.length <= targetLimits.name);
      return { type: "selected", trail: box && isTrail ? (trail as string[]) : null, box: isTrail && box ? box : null };
    }
    case "wheel": {
      const [x, y, dx, dy] = [message["x"], message["y"], message["dx"], message["dy"]];
      return isNumber(x) && isNumber(y) && isNumber(dx) && isNumber(dy) ? { type: "wheel", x, y, dx, dy, isZoom: message["isZoom"] === true } : undefined;
    }
    case "followed":
    case "places": {
      const { places } = message;
      if (typeof places !== "object" || places === null) return undefined;
      const read = Object.entries(places).slice(0, 500).flatMap(([id, value]): [string, Place][] => {
        const place = value === "hidden" || value === "lost" ? value : readBox(value);
        return place ? [[id, place]] : [];
      });
      return { type: message["type"], places: Object.fromEntries(read) };
    }
    default:
      return undefined;
  }
}
