import type { OutlinePart, PageOutline } from "@octave/contracts";

/**
 * Lists what someone can see and use on a mockup. The main process runs it in the hidden window that takes the picture,
 * in a world of its own, so the scripts of the page cannot reach it. Nothing can be imported here at run time.
 */

/** Those of `outlineLimits`. */
const limits = { parts: 700, name: 80, state: 400, look: 200, selector: 2000 };
const controls = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="slider"], [role="link"], [role="menuitem"], [contenteditable=""], [contenteditable="true"]';
const headings = 'h1, h2, h3, h4, h5, h6, legend, caption, [role="heading"]';
const regions = "[data-label]";
const pictures = "img, video, canvas, svg";
/** An icon belongs to what it stands beside. */
const iconSize = 40;

const clean = (text: string | null | undefined, limit = limits.name) => {
  const line = (text ?? "").replace(/[\s\0]+/g, " ").trim();
  return line.length > limit ? `${line.slice(0, limit - 1).trimEnd()}…` : line;
};
/** As someone reads it, with a space between blocks. */
const wordsIn = (element: Element) => clean((element as HTMLElement).innerText ?? element.textContent);

function selectorOf(element: Element) {
  const steps: string[] = [];
  for (let current: Element | null = element; current; current = current.parentElement) {
    const { id, localName } = current;
    if (id && !/\s/.test(id) && document.querySelectorAll(`#${CSS.escape(id)}`).length === 1) {
      steps.unshift(`#${CSS.escape(id)}`);
      break;
    }
    if (current === document.body) {
      steps.unshift("body");
      break;
    }
    const alike = [...(current.parentElement?.children ?? [])].filter((other) => other.localName === localName);
    steps.unshift(`${CSS.escape(localName)}${alike.length > 1 ? `:nth-of-type(${alike.indexOf(current) + 1})` : ""}`);
  }
  return steps.join(" > ").slice(0, limits.selector);
}

function roleOf(element: Element) {
  const role = element.getAttribute("role");
  const type = element.getAttribute("type") ?? "";
  if (role) return clean(role[0]!.toUpperCase() + role.slice(1));
  switch (element.localName) {
    case "a": return "Link";
    case "select": return "Choice";
    case "textarea": return "Field";
    case "summary": return "Fold";
    case "input": return /^(?:button|submit|reset)$/.test(type) ? "Button" : type === "checkbox" ? "Checkbox" : type === "radio" ? "Option" : type === "range" ? "Slider" : "Field";
    default: return element.matches("button") ? "Button" : "Field";
  }
}

function labelOf(element: Element) {
  const labels = (element as HTMLInputElement).labels;
  const described = element.getAttribute("aria-labelledby");
  return [
    element.getAttribute("data-label"),
    element.getAttribute("aria-label"),
    described && described.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" "),
    labels?.[0]?.textContent,
    element.getAttribute("placeholder"),
    element.getAttribute("alt"),
    element.getAttribute("title"),
  ].map((text) => clean(text)).find((text) => text !== "") ?? "";
}

function stateOf(element: Element) {
  const field = element as HTMLInputElement;
  const parts: unknown[] = [];
  if (element.localName === "select") parts.push([...(element as HTMLSelectElement).options].map(({ textContent }) => clean(textContent, 40)));
  if (element.localName === "input") parts.push(field.type, field.min, field.max, field.step);
  if (element.localName === "a") parts.push(element.getAttribute("href"));
  if (element.matches(":disabled") || element.getAttribute("aria-disabled") === "true") parts.push("disabled");
  if (field.readOnly) parts.push("read-only");
  if (field.required) parts.push("required");
  return clean(parts.length === 0 ? "" : JSON.stringify(parts), limits.state);
}

function lookOf(element: Element): OutlinePart["look"] {
  const { color, backgroundColor, fontSize, fontWeight, fontStyle, padding, margin, borderRadius, borderWidth, borderColor, borderStyle, opacity } = getComputedStyle(element);
  const join = (...values: string[]) => values.join(" ").slice(0, limits.look);
  return { colors: join(color, backgroundColor, opacity), text: join(fontSize, fontWeight, fontStyle), spacing: join(padding, margin), edges: join(borderRadius, borderWidth, borderStyle, borderStyle === "none" ? "" : borderColor) };
}

const hasOwnText = (element: Element) => [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && clean(node.nodeValue) !== "");

function describe(element: Element): Pick<OutlinePart, "kind" | "role" | "name" | "state"> | undefined {
  if (element.matches(controls)) return { kind: "control", role: roleOf(element), name: labelOf(element) || wordsIn(element) || clean((element as HTMLInputElement).value), state: stateOf(element) };
  // Whatever is in a button belongs to the button.
  if (element.parentElement?.closest(controls)) return undefined;
  if (element.matches(regions)) return { kind: "region", role: "Part", name: labelOf(element), state: "" };
  if (element.matches(headings)) return { kind: "heading", role: "Heading", name: wordsIn(element), state: "" };
  if (element.matches(pictures)) {
    const { width, height } = element.getBoundingClientRect();
    return (width > iconSize || height > iconSize) && !element.parentElement?.closest("svg") ? { kind: "image", role: "Picture", name: labelOf(element), state: "" } : undefined;
  }
  return hasOwnText(element) && !element.closest("svg") ? { kind: "text", role: "Text", name: wordsIn(element), state: "" } : undefined;
}

export function collect(): PageOutline {
  const parts: PageOutline = [];
  const places = new Map<Element, number>();
  if (!document.body) return parts;
  for (const element of document.body.querySelectorAll("*")) {
    if (parts.length >= limits.parts) break;
    if (element.matches("script, style, template, noscript, option, br") || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const { x, y, width, height } = element.getBoundingClientRect();
    if (width === 0 || height === 0) continue;
    const description = describe(element);
    if (!description) continue;
    let around = element.parentElement;
    while (around && !places.has(around)) around = around.parentElement;
    places.set(element, parts.length);
    parts.push({ ...description, look: lookOf(element), selector: selectorOf(element), box: { x: x + scrollX, y: y + scrollY, width, height }, inside: around ? places.get(around)! : null });
  }
  return parts;
}

/** Resolves once the page has stopped drawing. A page that never does is shown as it is by then. */
export function settle(quiet = 120, longest = 1500) {
  const started = performance.now();
  return new Promise<void>((resolve) => {
    let last = started;
    const observer = new MutationObserver(() => (last = performance.now()));
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    const look = () => {
      const now = performance.now();
      if (now - last < quiet && now - started < longest) return void requestAnimationFrame(look);
      observer.disconnect();
      for (const animation of document.getAnimations()) {
        try {
          // What fades in would be half there. One without an end cannot be finished.
          animation.finish();
        } catch {
          animation.pause();
        }
      }
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    };
    void document.fonts.ready.then(look);
  });
}
