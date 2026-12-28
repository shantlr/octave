import { useEffect, useEffectEvent, type RefObject } from "react";

/** A page in its sandbox keeps its keys to itself, so it reports Escape. Only the page that has the focus counts. */
export function useFrameEscape(area: RefObject<HTMLElement | null>, run: () => void) {
  const escape = useEffectEvent(({ data, source }: MessageEvent) => {
    const frame = area.current?.querySelector("iframe");
    if (data === "studio-escape" && frame && frame === document.activeElement && source === frame.contentWindow) run();
  });
  useEffect(() => {
    const listener = (event: MessageEvent) => escape(event);
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, []);
}
