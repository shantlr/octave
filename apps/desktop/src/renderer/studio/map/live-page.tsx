import type { DesignRevision } from "@octave/contracts";
import { useEffect, useEffectEvent, useMemo, useRef, useState, type RefObject } from "react";
import type { InspectorReply, InspectorRequest, Place, FollowedPart } from "../inspector-messages.ts";
import { createInspector } from "../inspector.ts";
import { readReply } from "../inspector-reply.ts";
import { prepareDesign } from "../preview-document.ts";
import { useMarkup } from "../use-studio.ts";
import { relayWheel } from "../wheel-relay.ts";
import type { PageRef } from "./review-items.ts";

/** A page that runs on the map. */
export interface LiveFrame {
  frame: RefObject<HTMLIFrameElement | null>;
  hasScripts: boolean;
  loads: number;
}

interface LivePageProps {
  page: PageRef;
  studio: DesignRevision["studio"];
  title: string;
  /** Whether someone can click and type in it. Otherwise the map gets the pointer. */
  isUsed: boolean;
  onLoaded: (live: LiveFrame | undefined) => void;
  onWheel?: (reply: Extract<InspectorReply, { type: "wheel" }>, frame: HTMLIFrameElement) => void;
  /** An action in the page leads to the screen in this folder. */
  onGo?: (folder: string) => void;
}

/** Drawn a moment after it has loaded. Until then its picture is seen through it. */
const untilDrawn = 80;

/** It lies over the picture of the same page, and is seen once it looks the same. */
export function LivePage({ page: { revisionId, digest }, studio, title, isUsed, onLoaded, onWheel, onGo }: LivePageProps) {
  const hasScripts = studio !== undefined;
  const html = useMarkup(hasScripts ? undefined : revisionId);
  const design = useMemo(() => (typeof html === "string" ? prepareDesign(html).preview : undefined), [html]);
  const frame = useRef<HTMLIFrameElement>(null);
  const [isReady, setIsReady] = useState(false);
  const loads = useRef(0);
  const report = useEffectEvent((live: LiveFrame | undefined) => onLoaded(live));
  useEffect(() => () => report(undefined), []);
  const turn = useEffectEvent((reply: InspectorReply) => {
    if (reply.type === "wheel" && frame.current) onWheel?.(reply, frame.current);
    // A page that nobody uses has no say in where the map looks.
    if (reply.type === "goes-to" && isUsed) onGo?.(reply.screen);
  });
  useEffect(() => {
    if (!hasScripts) return;
    const listen = ({ source, data }: MessageEvent) => {
      if (!source || source !== frame.current?.contentWindow) return;
      const reply = readReply(data);
      if (reply) turn(reply);
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [hasScripts]);
  if (!hasScripts && design === undefined) return null;
  return (
    <iframe
      ref={frame}
      className="live"
      title={title}
      sandbox={hasScripts ? "allow-scripts" : "allow-same-origin"}
      referrerPolicy="no-referrer"
      src={hasScripts ? `octave-studio://preview/${revisionId}/${digest}/${studio.path}/index.html` : undefined}
      srcDoc={hasScripts ? undefined : design}
      data-ready={isReady || undefined}
      data-used={isUsed || undefined}
      tabIndex={isUsed ? undefined : -1}
      onLoad={() => {
        const view = frame.current?.contentWindow;
        // Its document goes away with it, and the listener too.
        if (!hasScripts && view && frame.current?.contentDocument) relayWheel(view, turn);
        loads.current += 1;
        onLoaded({ frame, hasScripts, loads: loads.current });
        requestAnimationFrame(() => setTimeout(() => setIsReady(true), untilDrawn));
      }}
    />
  );
}

/** Where some parts of a page are, for as long as it runs. Empty until the page says it. */
export function useFollowed(live: LiveFrame | undefined, parts: FollowedPart[]) {
  const [places, setPlaces] = useState<Record<string, Place>>({});
  const list = JSON.stringify(parts);
  const direct = useRef<(request: InspectorRequest) => void>(undefined);
  const ask = (request: InspectorRequest) => {
    if (live?.hasScripts) live.frame.current?.contentWindow?.postMessage({ octaveStudio: request }, "*");
    else direct.current?.(request);
  };
  useEffect(() => {
    const wanted = JSON.parse(list) as FollowedPart[];
    setPlaces({});
    if (!live || wanted.length === 0) return;
    const receive = (reply: InspectorReply | undefined) => {
      if (reply?.type === "followed") setPlaces(reply.places);
      else if (reply?.type === "ready") ask({ type: "follow", parts: wanted });
    };
    const listen = ({ source, data }: MessageEvent) => {
      if (source && source === live.frame.current?.contentWindow) receive(readReply(data));
    };
    const view = live.frame.current?.contentWindow;
    if (live.hasScripts) window.addEventListener("message", listen);
    else if (view && live.frame.current?.contentDocument?.body) direct.current = createInspector(view, receive);
    ask({ type: "follow", parts: wanted });
    return () => {
      ask({ type: "follow", parts: [] });
      direct.current = undefined;
      window.removeEventListener("message", listen);
    };
  }, [live, list]);
  return { places, show: (selector: string) => ask({ type: "show", selector }) };
}
