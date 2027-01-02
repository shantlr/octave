import type { InspectorReply, InspectorRequest } from "./inspector-messages.ts";
import { createInspector } from "./inspector.ts";
import { createTweaker } from "./page-tweaks.ts";
import { relayWheel } from "./wheel-relay.ts";

/**
 * The part of the Studio inside a mockup that has scripts. The app adds it to the end of the page.
 * It takes requests only from the window around it. The page has the same rights as this script, so what it says is only a hint.
 */
document.currentScript?.remove();
const outside = window.parent;
const say = (message: InspectorReply) => outside.postMessage({ octaveStudio: message }, "*");
const inspect = createInspector(window, say);
const tweak = createTweaker(window);
relayWheel(window, say);

window.addEventListener("message", ({ source, data }: MessageEvent<{ octaveStudio?: InspectorRequest }>) => {
  if (source !== outside || !data?.octaveStudio) return;
  if (data.octaveStudio.type === "tweak") tweak(data.octaveStudio.tweaks);
  else inspect(data.octaveStudio);
});
window.addEventListener("keydown", (event) => {
  const { key, metaKey, ctrlKey, altKey, shiftKey, repeat, isComposing, defaultPrevented, target } = event;
  // Escape in a sandboxed page cannot bubble to the window around it. Something open in the page closes first.
  if (key === "Escape" && !repeat && !isComposing && !defaultPrevented && !document.querySelector(':modal, :popover-open:not([popover="manual"])')) outside.postMessage("studio-escape", "*");
  // A page that has a use for the key itself keeps it.
  if (key.toLowerCase() !== "c" || metaKey || ctrlKey || altKey || shiftKey || repeat || isComposing || defaultPrevented) return;
  if (target instanceof Element && target.closest("input, textarea, select, [contenteditable]")) return;
  say({ type: "toggle" });
});
// The page shows what the action does, and the map goes on to where it leads.
window.addEventListener("click", ({ target }) => {
  const action = target instanceof Element ? target.closest("[data-goes-to]") : null;
  if (action && !action.matches(":disabled, [aria-disabled=true]")) say({ type: "goes-to", screen: action.getAttribute("data-goes-to")!.replace(/^(?:\.\/)?(?:studio\/)?/, "").split("/")[0]! });
});
say({ type: "ready" });
