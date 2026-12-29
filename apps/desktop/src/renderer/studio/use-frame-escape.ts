import { useEffect, useEffectEvent, type RefObject } from "react";

/**
 * A page in its sandbox keeps its keys to itself. One with scripts reports Escape, and for any other the main process does.
 * Only the page that has the focus counts.
 */
export function useFrameEscape(area: RefObject<HTMLElement | null>, run: (page: HTMLIFrameElement) => void) {
  const escape = useEffectEvent((source?: MessageEventSource | null) => {
    const page = document.activeElement;
    if (page instanceof HTMLIFrameElement && area.current?.contains(page) && (source === undefined || source === page.contentWindow)) run(page);
  });
  useEffect(() => {
    const listener = ({ data, source }: MessageEvent) => {
      if (data === "studio-escape") escape(source);
    };
    window.addEventListener("message", listener);
    const stop = window.octave.onPageEscape(() => escape());
    return () => {
      window.removeEventListener("message", listener);
      stop();
    };
  }, []);
}
