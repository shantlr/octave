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
  const begin = useEffectEvent(() => {
    ask({ type: "start" });
    ask({ type: "watch", comments: watched });
  });
  const receive = useEffectEvent((reply: InspectorReply) => {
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
  }, [hasScripts]);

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
  }, [isOn, hasScripts, hasScripts ? 0 : loads]);

  const list = JSON.stringify(watched);
  useEffect(() => {
    if (isOn) ask({ type: "watch", comments: watched });
  }, [isOn, list]);
  return ask;
}
