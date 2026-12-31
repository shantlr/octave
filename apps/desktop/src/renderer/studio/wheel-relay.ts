import type { InspectorReply } from "./inspector-messages.ts";

/** A page keeps the wheel to itself. On the map, a pinch over it still zooms the map, and what the page cannot scroll moves the map. Runs inside the page, so nothing else can be imported here. */
export function relayWheel(view: Window, say: (message: InspectorReply) => void) {
  const page = view.document;
  const canScroll = (from: Element | null, dx: number, dy: number) => {
    const root = page.scrollingElement ?? page.documentElement;
    for (let element = from; element; element = element.parentElement) {
      const { overflowX, overflowY } = view.getComputedStyle(element);
      const isRoot = element === root;
      const fits = (at: number, seen: number, all: number, by: number) => (by < 0 ? at > 0.5 : by > 0 && at + seen < all - 0.5);
      if ((isRoot ? overflowY !== "hidden" : /auto|scroll/.test(overflowY)) && fits(element.scrollTop, element.clientHeight, element.scrollHeight, dy)) return true;
      if ((isRoot ? overflowX !== "hidden" : /auto|scroll/.test(overflowX)) && fits(element.scrollLeft, element.clientWidth, element.scrollWidth, dx)) return true;
    }
    return false;
  };
  /** A turn that began inside of the page stays there, also once the page has reached its end. */
  let scrolledAt = -Infinity;
  const listen = (event: WheelEvent) => {
    if (event.defaultPrevented) return;
    const isZoom = event.ctrlKey || event.metaKey;
    const unit = event.deltaMode === 1 ? 16 : 1;
    const [dx, dy] = [event.deltaX * unit, event.deltaY * unit];
    const target = event.target as Element | null;
    if (!isZoom && canScroll(target?.nodeType === 1 ? target : null, dx, dy)) {
      scrolledAt = event.timeStamp;
      return;
    }
    event.preventDefault();
    if (!isZoom && event.timeStamp - scrolledAt < 250) {
      scrolledAt = event.timeStamp;
      return;
    }
    say({ type: "wheel", x: event.clientX, y: event.clientY, dx, dy, isZoom });
  };
  page.addEventListener("wheel", listen, { passive: false });
  return () => page.removeEventListener("wheel", listen);
}
