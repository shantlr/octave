import { useLayoutEffect, useRef, type RefObject } from "react";
import { isMac } from "../shortcuts.ts";
import { checkBindings, readPress, resolve, type Binding, type Layer, type Shortcut } from "./resolve.ts";

type Root = RefObject<HTMLElement | null>;
type Scope = "workspace" | "interaction" | Root;
const registered = new Map<symbol, { scope: Scope; bindings: readonly Binding[]; allow: readonly Shortcut[] }>();

/** A ref scopes keys to focus inside a pane, or to the open lifetime of a native overlay. */
export function useShortcuts(scope: Scope, bindings: readonly Binding[], allow: readonly Shortcut[] = []) {
  // Updating callbacks must not reorder overlapping interactions.
  const id = useRef(Symbol());
  const active = bindings.length > 0 || allow.length > 0;
  useLayoutEffect(() => {
    const key = id.current;
    return () => { registered.delete(key); };
  }, [scope, active]);
  useLayoutEffect(() => {
    if (active) registered.set(id.current, { scope, bindings, allow });
  });
}

// Native top-layer order follows showModal/showPopover, independent of DOM and React render order.
const order = new WeakMap<Element, number>();
let sequence = 0;
document.addEventListener("beforetoggle", event => {
  if (event.target instanceof HTMLElement && (event as ToggleEvent).newState === "open") order.set(event.target, ++sequence);
}, true);

function layers(target: Element) {
  const workspace: Layer = { name: "workspace", bindings: [] };
  const interactions: Layer[] = [];
  const roots = new Map<Element, Layer>();
  const overlays = [...document.querySelectorAll("dialog[open], :popover-open")]
    .sort((a, b) => (order.get(b) ?? 0) - (order.get(a) ?? 0));
  for (const root of overlays) roots.set(root, { name: root.getAttribute("aria-label") ?? root.className, bindings: [], allow: [] });
  for (const { scope, bindings, allow } of registered.values()) {
    let layer: Layer;
    if (scope === "interaction") {
      interactions.unshift({ name: scope, bindings });
      continue;
    }
    if (scope === "workspace") layer = workspace;
    else {
      const root = scope.current;
      if (!root) continue;
      layer = roots.get(root) ?? { name: root.className, bindings: [] };
      if (overlays.includes(root) && allow.length) layer.allow = allow;
      roots.set(root, layer);
    }
    layer.bindings = [...layer.bindings, ...bindings];
  }
  const panes: Element[] = [];
  for (let node: Element | null = target; node; node = node.parentElement) {
    const layer = roots.get(node);
    if (layer && !overlays.includes(node)) panes.push(node);
  }
  const stack: Layer[] = [];
  for (const overlay of overlays) {
    // A focused pane inside the overlay can override its containing dialog.
    while (panes.length && overlay.contains(panes[0]!)) stack.push(roots.get(panes.shift()!)!);
    stack.push(roots.get(overlay)!);
  }
  stack.push(...interactions, ...panes.map(root => roots.get(root)!), workspace);
  if (import.meta.env.DEV) stack.forEach(checkBindings);
  return stack;
}

// A closed list is only a button. It keeps the letters that it searches with.
const editing = "input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox], [role=combobox]:not(button[aria-expanded=false]), [role=listbox]";
const navigation = /^(Enter| |Tab|Arrow\w+|Home|End|PageUp|PageDown)$/;

/** The programs in a terminal and the page in a frame need their keys. A key on the frame itself was passed on for its page. */
export const belongsElsewhere = (target: Element) => target.closest(".terminal-screen") !== null || (document.activeElement instanceof HTMLIFrameElement && target !== document.activeElement);

// Let local control navigation and native editing take precedence.
window.addEventListener("keydown", event => {
  const press = readPress(event, isMac);
  if (!press) return;
  const target = event.target instanceof Element ? event.target : document.activeElement ?? document.body;
  // Command never belongs to a program in the terminal. On other systems, Control does.
  const isTerminal = !!target.closest(".terminal-screen");
  if (belongsElsewhere(target) && !(isTerminal && isMac && press.mod)) return;
  if (!press.mod && navigation.test(event.key) && target.closest("button, a, [role=option], [role=slider], [role=separator]")) return;
  const stack = layers(target);
  const result = resolve(stack, { ...press, editing: !isTerminal && !!target.closest(editing) });
  if (import.meta.env.DEV && sessionStorage.getItem("debugShortcuts")) console.debug(stack.map(layer => layer.name), result.layer?.name, result.reason);
  if (result.reason === "matched") {
    event.preventDefault();
    result.binding.run();
  } else if (result.reason === "disabled" || result.reason === "repeat" || (event.repeat && event.key === "Escape" && result.reason === "blocked")) {
    event.preventDefault();
  }
});
