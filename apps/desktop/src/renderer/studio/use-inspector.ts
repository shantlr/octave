import type { DesignTarget, Drawing } from "@octave/contracts";
import { useEffect, useEffectEvent, useRef, type RefObject } from "react";
import type { InspectorReply, InspectorRequest, WatchedComment } from "./inspector-messages.ts";
import { createInspector } from "./inspector.ts";
import { readReply } from "./inspector-reply.ts";

interface InspectorOptions {
  frame: RefObject<HTMLIFrameElement | null>;
  /** A page with scripts has its own inspector inside. Any other is read from here. */
  hasScripts: boolean;
  isOn: boolean;
  /** Grows each time the frame has loaded a page. */
  loads: number;
  watched: WatchedComment[];
  onReply: (reply: InspectorReply) => void;
}

/** Talks to the page of a preview. The returned function does nothing while nobody comments. */
export function useInspector({ frame, hasScripts, isOn, loads, watched, onReply }: InspectorOptions) {
  const direct = useRef<(request: InspectorRequest) => void>(undefined);
  const ask = (request: InspectorRequest) => {
    if (hasScripts) frame.current?.contentWindow?.postMessage({ octaveStudio: request }, "*");
    else direct.current?.(request);
  };
  // Keep the stroke usable even when a scripted preview stops responding.
  const pending = useRef(new Map<string, (parts: DesignTarget[]) => void>());
  function inspectDrawing(drawing: Drawing) {
    return new Promise<Drawing>(resolve => {
      const requestId = crypto.randomUUID();
      const finish = (parts: DesignTarget[]) => {
        pending.current.delete(requestId);
        clearTimeout(timer);
        resolve(parts.length ? { ...drawing, circled: parts } : drawing);
      };
      const timer = setTimeout(() => finish([]), 350);
      pending.current.set(requestId, finish);
      try {
        ask({ type: "inspectDrawing", requestId, points: drawing.points });
      } catch {
        // The frame may have navigated or detached during the gesture.
        finish([]);
      }
    });
  }
  const begin = useEffectEvent(() => {
    ask({ type: "start" });
    ask({ type: "watch", comments: watched });
  });
  const receive = useEffectEvent((reply: InspectorReply) => {
    if (reply.type === "circled") return pending.current.get(reply.requestId)?.(reply.parts);
    // The page was loaded again, and its inspector knows nothing.
    if (reply.type === "ready") {
      if (isOn) begin();
    } else onReply(reply);
  });

  useEffect(() => {
    if (!hasScripts) return;
    const listen = ({ source, data }: MessageEvent) => {
      if (!source || source !== frame.current?.contentWindow) return;
      const reply = readReply(data);
      if (reply) receive(reply);
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [hasScripts, frame]);

  useEffect(() => {
    if (!isOn) return;
    if (!hasScripts) {
      const page = frame.current?.contentWindow;
      if (!page || !frame.current?.contentDocument?.body) return;
      direct.current = createInspector(page, (reply) => receive(reply));
    }
    begin();
    return () => {
      ask({ type: "stop" });
      direct.current = undefined;
    };
    // A static page needs a new inspector for each document. One with scripts says by itself when it is ready.
    // On the map, the same layer goes on with the frame of another page.
  }, [isOn, frame, hasScripts, hasScripts ? 0 : loads]);

  const list = JSON.stringify(watched);
  useEffect(() => {
    if (isOn) ask({ type: "watch", comments: watched });
  }, [isOn, frame, list]);
  return { ask, inspectDrawing };
}
