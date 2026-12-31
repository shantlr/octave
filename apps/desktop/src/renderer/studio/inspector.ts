import { drawingLoop } from "./drawing-loop.ts";
import type { DesignTarget, Drawing } from "@octave/contracts";
import type { Box, FollowedPart, InspectorReply, InspectorRequest, Place, WatchedComment } from "./inspector-messages.ts";

/**
 * Finds and follows the parts of a mockup that someone can point at.
 * It runs in two places. The Studio calls it directly for a page without scripts. For a page with scripts, whose document
 * is out of reach, `inspector-frame.ts` runs it inside the frame. There, the page could imitate its answers, so nobody trusts them.
 * It only reads the page. All that it draws is drawn by the Studio, outside of the frame.
 */

/** An element, or only the words that stand directly in it. */
interface Part {
  element: Element;
  text: Text | null;
}

/** The sizes are those of `targetLimits`. Nothing can be imported here at run time. */
const limits = { trail: 12, name: 40, selector: 2000, words: 400, snippet: 1100 };
/** An icon is one thing for a person. Its lines can still be reached with the arrow keys. */
const iconSize = 40;
const pictures = "img, canvas, video, picture, object, embed, iframe";
const spoken: Record<string, string> = {
  body: "Page", main: "Main area", nav: "Navigation", header: "Header", footer: "Footer", section: "Section", article: "Article", aside: "Sidebar", form: "Form", ul: "List", ol: "List", li: "List item", table: "Table", thead: "Table head", tbody: "Table body", tr: "Row", td: "Cell", th: "Cell", button: "Button", a: "Link", input: "Field", textarea: "Field", select: "Choice", label: "Label", img: "Image", video: "Video", canvas: "Drawing", p: "Paragraph", hr: "Divider", path: "Shape", line: "Line", polyline: "Line", polygon: "Shape", rect: "Rectangle", circle: "Circle", ellipse: "Ellipse", g: "Group", use: "Shape", dialog: "Dialog",
};

export function createInspector(view: Window, reply: (message: InspectorReply) => void) {
  const page = view.document;
  let isOn = false;
  /** From the part under the pointer to the page. */
  let chain: Part[] = [];
  let depth = 0;
  let pointer: { x: number; y: number } | undefined;
  let watched: WatchedComment[] = [];
  let timer = 0;
  let sent = { selected: "", places: "" };
  let followed: { parts: FollowedPart[]; timer: number; sent: string } = { parts: [], timer: 0, sent: "" };

  const clean = (text: string | null | undefined) => (text ?? "").replace(/[\s\0]+/g, " ").trim();
  const cut = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text);
  const parentOf = (element: Element) => (element === page.body ? null : element.parentElement);
  const isDrawing = (element: Element) => element.namespaceURI === "http://www.w3.org/2000/svg";
  const isShape = (element: Element) => isDrawing(element) && element.localName !== "svg";
  const textsOf = (element: Element) => [...element.childNodes].filter((node): node is Text => node.nodeType === 3 && clean(node.nodeValue) !== "");
  const contains = ({ x, y, width, height }: Box, at: { x: number; y: number }) => at.x >= x && at.y >= y && at.x <= x + width && at.y <= y + height;
  const toBox = ({ x, y, width, height }: Box): Box => ({ x, y, width, height });

  function linesOf(text: Text) {
    const range = page.createRange();
    range.selectNodeContents(text);
    return { all: toBox(range.getBoundingClientRect()), each: [...range.getClientRects()].map(toBox) };
  }
  const boxOf = ({ element, text }: Part) => (text ? linesOf(text).all : toBox(element.getBoundingClientRect()));
  const isAlike = (one: Box, other: Box) => (["x", "y", "width", "height"] as const).every((side) => Math.abs(one[side] - other[side]) <= 1.5);
  /** Something with `display: contents` has no box, but its children do. */
  const isVisible = (element: Element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true });

  /** What is left of a box after every scrolling or clipping parent, and the window. Undefined when nothing is. */
  function visiblePart({ element, text }: Part): Box | undefined {
    if (!isVisible(element)) return undefined;
    const box = boxOf({ element, text });
    let [left, top, right, bottom] = [Math.max(0, box.x), Math.max(0, box.y), Math.min(view.innerWidth, box.x + box.width), Math.min(view.innerHeight, box.y + box.height)];
    for (let parent = text ? element : parentOf(element); parent && parent !== page.body; parent = parentOf(parent)) {
      const { overflowX, overflowY, position } = view.getComputedStyle(parent);
      if (overflowX !== "visible" || overflowY !== "visible") {
        const outer = parent.getBoundingClientRect();
        [left, top, right, bottom] = [Math.max(left, outer.left), Math.max(top, outer.top), Math.min(right, outer.right), Math.min(bottom, outer.bottom)];
      }
      if (position === "fixed") break;
    }
    // A straight line in a drawing has no height.
    return right < left || bottom < top || (right === left && bottom === top) ? undefined : box;
  }

  function labelOf(element: Element) {
    return ["data-label", "data-target", "aria-label", "alt", "title"].map((name) => clean(element.getAttribute(name))).find((label) => label !== "");
  }

  /** Words like "balance-card" say more than "Container". Those of a style library do not. */
  function classWords(element: Element) {
    const names = [element.id, ...element.classList].filter((word) => /^[a-z][a-z]{2,}(?:[-_][a-z]{2,}){0,3}$/i.test(word) && !/^(?:flex|grid|block|inline|hidden|relative|absolute|fixed|sticky|static|container|wrapper|inner|outer|row|col|active|selected|open|text|font|items|justify|rounded|shadow|border|overflow|truncate|uppercase)(?:[-_]|$)/i.test(word));
    // "income-card" says more than "card" next to it.
    const name = names.sort((one, other) => other.split(/[-_]/).length - one.split(/[-_]/).length)[0];
    const words = name?.replace(/[-_]+/g, " ").toLowerCase();
    return words ? words[0]!.toUpperCase() + words.slice(1) : "";
  }

  function nameOf({ element, text }: Part): string {
    // A button and its words would have the same name otherwise.
    if (text) return `Text “${cut(clean(text.nodeValue), limits.name)}”`;
    const tag = element.localName;
    const label = labelOf(element);
    if (label) return cut(label, limits.name);
    if (tag === "body") return "Page";
    if (tag === "svg") {
      const title = clean([...element.children].find(({ localName }) => localName === "title")?.textContent);
      const { width, height } = element.getBoundingClientRect();
      return title ? cut(title, limits.name) : width <= iconSize && height <= iconSize ? "Icon" : "Drawing";
    }
    if (tag === "input" || tag === "textarea") return cut(clean((element as HTMLInputElement).placeholder), limits.name) || "Field";
    // Reading all the text of a whole page for each move of the pointer would be slow.
    const isSmall = element.childElementCount <= 3 && !element.querySelector(":scope > * > * > *");
    const words = isSmall && !element.querySelector("style, script") ? clean(element.textContent) : "";
    if (words && (element.childElementCount === 0 || /^(?:button|a|h[1-6]|label|li|th|td|p|summary)$/.test(tag))) return cut(words, limits.name);
    const heading = element.querySelector("h1, h2, h3, h4, h5, h6, legend, caption, figcaption");
    const title = tag === "main" ? "" : clean(heading?.textContent);
    return title ? cut(title, limits.name) : classWords(element) || spoken[tag] || "Container";
  }

  /** The words that someone sees at this point, when they stand directly in the element. */
  const textAt = (element: Element, at: { x: number; y: number }) => textsOf(element).find((text) => linesOf(text).each.some((line) => contains(line, at))) ?? null;

  /** Whether the element itself shows something here. A layer that only holds others must not cover what lies below it. */
  function paints(element: Element, at: { x: number; y: number }) {
    if (isShape(element) || element.matches(`${pictures}, input, textarea, select, button, svg, hr`)) return true;
    return hasSurface(element) || textAt(element, at) !== null;
  }

  function hasSurface(element: Element) {
    const style = view.getComputedStyle(element);
    const hasColor = (color: string) => color !== "transparent" && !/[,/]\s*0(?:\.0+)?\)$/.test(color);
    return hasColor(style.backgroundColor) || style.backgroundImage !== "none" || style.boxShadow !== "none" || (parseFloat(style.borderTopWidth) > 0 && hasColor(style.borderTopColor));
  }

  /** The words of a button are something else than the button. Those of a plain paragraph are all there is to it. */
  const hasOwnWords = (element: Element) => !isShape(element) && (element.childElementCount > 0 || hasSurface(element));

  function topAt(at: { x: number; y: number }) {
    const stack = page.elementsFromPoint(at.x, at.y).filter((element) => element !== page.documentElement && isVisible(element));
    // Nobody sees an empty layer over the page, or the box around a message in its corner.
    const isUnseenLayer = (element: Element) => !paints(element, at) && ((element.childElementCount === 0 && textsOf(element).length === 0) || /absolute|fixed/.test(view.getComputedStyle(element).position));
    const first = stack.find((element) => !isUnseenLayer(element));
    const painted = stack.find((element) => paints(element, at));
    // Between two cards, the page shows through. What someone means there is what holds the cards.
    return first && painted && !painted.contains(first) ? painted : (first ?? page.body);
  }

  function chainFrom(start: Part): Part[] {
    const parts: Part[] = [start];
    for (let element = start.text ? start.element : parentOf(start.element); element; element = parentOf(element)) {
      const { width, height } = element.getBoundingClientRect();
      if (width === 0 && height === 0) continue;
      const part = { element, text: null };
      const last = parts.at(-1)!;
      // A box around exactly the same place is the same thing for a person. The one that says more about it stays.
      if (isAlike(boxOf(last), boxOf(part))) {
        if (last.text || weight(element) > weight(last.element)) parts[parts.length - 1] = part;
      } else parts.push(part);
    }
    return parts;
  }
  const weight = (element: Element) => (element === page.body ? 3 : labelOf(element) ? 2 : element.matches(`a, button, input, select, textarea, svg, h1, h2, h3, h4, h5, h6, ${pictures}`) ? 1 : 0);

  function select(parts: Part[]) {
    chain = parts;
    const icon = chain.findIndex(({ element, text }) => {
      const { width, height } = element.getBoundingClientRect();
      return !text && element.localName === "svg" && width <= iconSize && height <= iconSize;
    });
    depth = Math.max(0, icon);
  }

  function point(at: { x: number; y: number }) {
    pointer = at;
    const element = topAt(at);
    select(chainFrom({ element, text: hasOwnWords(element) ? textAt(element, at) : null }));
  }

  const isWorthwhile = ({ element, text }: Part) => {
    if (/^(?:script|style|template|defs|title|desc|br|wbr|symbol|clipPath|mask|linearGradient|radialGradient)$/.test(element.localName) || !isVisible(element)) return false;
    const { width, height } = boxOf({ element, text });
    return width > 0 || height > 0;
  };

  /** The parts directly inside. A box that adds nothing is left out here as well. */
  function insideOf({ element, text }: Part): Part[] {
    if (text) return [];
    const nodes = [...element.childNodes].flatMap((node): Part[] => {
      if (node.nodeType === 1) return [{ element: node as Element, text: null }];
      return node.nodeType === 3 && hasOwnWords(element) && clean(node.nodeValue) !== "" ? [{ element, text: node as Text }] : [];
    });
    const parts = nodes.filter(isWorthwhile);
    const [only] = parts;
    return parts.length === 1 && only && isAlike(boxOf(only), boxOf({ element, text: null })) ? insideOf(only) : parts;
  }

  function step(to: "parent" | "child" | "next" | "previous") {
    const current = chain[depth];
    if (!current) return select([{ element: page.body, text: null }]);
    if (to === "parent") depth = Math.min(chain.length - 1, depth + 1);
    else if (to === "child") {
      // Back on the way that led up here, and further in from there.
      if (depth > 0) depth -= 1;
      else {
        const [first] = insideOf(current);
        if (first) chain = [first, ...chain];
      }
    } else {
      const parent = chain[depth + 1];
      if (!parent) return;
      const siblings = insideOf(parent);
      const at = siblings.findIndex(({ element, text }) => (text ? text === current.text : !current.text && element.contains(current.element)));
      const next = siblings[at + (to === "next" ? 1 : -1)];
      if (at === -1 || !next) return;
      chain = [next, ...chain.slice(depth + 1)];
      depth = 0;
    }
  }

  /** Counts from the nearest element with an ID of its own, so it does not depend on classes that a click can change. */
  function selectorOf(element: Element) {
    const steps: string[] = [];
    for (let current: Element | null = element; current; current = current.parentElement) {
      const { id, localName } = current;
      if (id && !/\s/.test(id) && page.querySelectorAll(`#${CSS.escape(id)}`).length === 1) {
        steps.unshift(`#${CSS.escape(id)}`);
        break;
      }
      if (current === page.body) {
        steps.unshift("body");
        break;
      }
      const alike = [...(current.parentElement?.children ?? [])].filter((other) => other.localName === localName);
      steps.unshift(`${CSS.escape(localName)}${alike.length > 1 ? `:nth-of-type(${alike.indexOf(current) + 1})` : ""}`);
    }
    return steps.join(" > ");
  }

  function snippetOf(element: Element) {
    // A whole page would be long, and only its start is kept. Its depth is cut before the text is made.
    const copy = element.cloneNode(false) as Element;
    const fill = (from: Element, to: Element, left: number) => {
      for (const child of from.childNodes) {
        if (to.childNodes.length > 24) return;
        const next = child.cloneNode(false);
        to.append(next);
        if (child.nodeType === 1 && left > 0) fill(child as Element, next as Element, left - 1);
      }
    };
    fill(element, copy, 5);
    return cut(copy.outerHTML.replaceAll("\0", "").replace(/data:[^"')\s]{80,}/g, "data:…"), limits.snippet);
  }

  function describe(parts: Part[], at?: { x: number; y: number }): DesignTarget | null {
    const current = parts[0];
    if (!current?.element.isConnected) return null;
    const { element, text } = current;
    const selector = selectorOf(element);
    if (selector.length > limits.selector) return null;
    const { x, y, width, height } = element.getBoundingClientRect();
    const percent = (part: number, whole: number) => Math.min(100, Math.max(0, Math.round((part / whole) * 100)));
    const isPicture = at !== undefined && width > 0 && height > 0 && !text && element.matches(pictures) && contains({ x, y, width, height }, at);
    return {
      trail: parts.slice(0, limits.trail).map(nameOf).reverse(),
      selector,
      words: text && { text: clean(text.nodeValue).slice(0, limits.words), index: textsOf(element).indexOf(text) },
      point: isPicture ? { x: percent(at!.x - x, width), y: percent(at!.y - y, height) } : null,
      snippet: snippetOf(element),
    };
  }

  const trail = () => chain.slice(depth, depth + limits.trail).map(nameOf).reverse();

  /** Sample only what is visible through the loop. A container behind a gap
   * does not qualify just because the stroke lies inside its bounds. */
  function circled(points: Drawing["points"]): DesignTarget[] {
    const loop = drawingLoop(points);
    if (!loop) return [];
    const { left, top, width, height, inside } = loop;
    const hits = new Map<Element, number>();
    for (let row = 0; row < 7; row++) {
      for (let col = 0; col < 7; col++) {
        const x = left + (col + 0.5) * width / 7;
        const y = top + (row + 0.5) * height / 7;
        if (!inside(x, y)) continue;
        const at = { x: x - view.scrollX, y: y - view.scrollY };
        const element = topAt(at);
        if (element === page.body || !paints(element, at)) continue;
        const rect = element.getBoundingClientRect();
        // A short label may occupy just the start of a full-width heading.
        const text = textAt(element, at);
        const box = text && (rect.width > width || rect.height > height) ? linesOf(text).all : rect;
        if (box.width > width * 1.25 || box.height > height * 1.25) continue;
        if (!inside(box.x + view.scrollX + box.width / 2, box.y + view.scrollY + box.height / 2)) continue;
        hits.set(element, (hits.get(element) ?? 0) + 1);
      }
    }
    const parts: DesignTarget[] = [];
    for (const [element] of [...hits].sort((a, b) => b[1] - a[1])) {
      const part = describe(chainFrom({ element, text: null }));
      if (part && !parts.some(other => other.selector === part.selector)) parts.push(part);
      if (parts.length === 4) break;
    }
    return parts;
  }

  function find({ target, isChanged }: WatchedComment): Part | undefined {
    if (!("selector" in target)) return undefined;
    const { selector, words, snippet } = target;
    let element: Element | null = null;
    try {
      element = page.querySelector(selector);
    } catch {
      // The page has gone on to something that this selector does not fit.
    }
    if (!element || (isChanged && snippetOf(element) !== snippet)) return undefined;
    if (!words) return { element, text: null };
    const text = textsOf(element)[words.index];
    return text && clean(text.nodeValue).slice(0, limits.words) === words.text ? { element, text } : undefined;
  }

  function placeOf(comment: WatchedComment): Place {
    if ("points" in comment.target) {
      if (comment.isChanged) return "lost";
      const xs = comment.target.points.map(([x]) => x - view.scrollX);
      const ys = comment.target.points.map(([, y]) => y - view.scrollY);
      const x = Math.min(...xs), y = Math.min(...ys);
      const right = Math.max(...xs), bottom = Math.max(...ys);
      if (right < 0 || bottom < 0 || x > view.innerWidth || y > view.innerHeight) return "hidden";
      return { x, y, width: right - x, height: bottom - y };
    }
    // A place on the map is on no page.
    if (!("selector" in comment.target)) return "lost";
    const part = find(comment);
    if (!part) return "lost";
    const box = visiblePart(part);
    if (!box) return "hidden";
    const { point: spot } = comment.target;
    return spot ? { x: box.x + (box.width * spot.x) / 100, y: box.y + (box.height * spot.y) / 100, width: 0, height: 0 } : box;
  }

  /** Scripts, animations and scrolling can move anything at any time, so everything is measured again for each picture. */
  function look() {
    if (!isOn) return;
    timer = requestAnimationFrame(look);
    report();
  }

  function report() {
    // The page took the selected part away.
    if (chain[depth] && !chain[depth]!.element.isConnected) select([]);
    const current = chain[depth];
    const selected: InspectorReply = { type: "selected", trail: current ? trail() : null, box: current ? boxOf(current) : null };
    const places: InspectorReply = { type: "places", places: {
      viewport: { x: view.scrollX, y: view.scrollY, width: view.innerWidth, height: view.innerHeight },
      ...Object.fromEntries(watched.map((comment) => [comment.id, placeOf(comment)])),
    } };
    const now = { selected: JSON.stringify(selected), places: JSON.stringify(places) };
    if (now.selected !== sent.selected) reply(selected);
    if (now.places !== sent.places) reply(places);
    sent = now;
  }

  function scroll({ x, y, dx, dy }: { x: number; y: number; dx: number; dy: number }) {
    const root = page.scrollingElement ?? page.documentElement;
    for (let element = page.elementFromPoint(x, y); element && element !== root && element !== page.body; element = element.parentElement) {
      const { overflowX, overflowY } = view.getComputedStyle(element);
      const before = [element.scrollLeft, element.scrollTop];
      element.scrollBy({ left: /auto|scroll/.test(overflowX) ? dx : 0, top: /auto|scroll/.test(overflowY) ? dy : 0, behavior: "instant" });
      if (element.scrollLeft !== before[0] || element.scrollTop !== before[1]) return;
    }
    view.scrollBy({ left: dx, top: dy, behavior: "instant" });
  }

  /** Undefined for a selector that no page understands. */
  function first(selector: string) {
    try {
      return page.querySelector(selector) ?? undefined;
    } catch {
      return undefined;
    }
  }

  function follow() {
    if (followed.parts.length === 0) return;
    followed.timer = requestAnimationFrame(follow);
    const places = Object.fromEntries(followed.parts.map(({ id, selector }): [string, Place] => {
      const element = first(selector);
      return [id, element ? (visiblePart({ element, text: null }) ?? "hidden") : "lost"];
    }));
    const now = JSON.stringify(places);
    if (now !== followed.sent) reply({ type: "followed", places });
    followed.sent = now;
  }

  /** Otherwise an icon that lets the pointer through could not be found. The pointer itself never gets here meanwhile. */
  const reach = new (view as Window & typeof globalThis).CSSStyleSheet();
  reach.replaceSync("*, *::before, *::after { pointer-events: auto !important; }");

  return (request: InspectorRequest) => {
    switch (request.type) {
      case "start":
        if (isOn) return;
        isOn = true;
        sent = { selected: "", places: "" };
        page.adoptedStyleSheets = [...page.adoptedStyleSheets, reach];
        timer = requestAnimationFrame(look);
        break;
      case "stop":
        if (!isOn) return;
        isOn = false;
        cancelAnimationFrame(timer);
        page.adoptedStyleSheets = page.adoptedStyleSheets.filter((sheet) => sheet !== reach);
        select([]);
        pointer = undefined;
        return;
      case "point":
        point(request);
        break;
      case "leave":
        pointer = undefined;
        select([]);
        break;
      case "step":
        // The point belongs to what was under the pointer, not to what the keys lead to.
        pointer = undefined;
        step(request.to);
        chain[depth]?.element.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
        break;
      case "inspectDrawing":
        reply({ type: "circled", requestId: request.requestId, parts: circled(request.points) });
        return;
      case "pick":
        reply({ type: "picked", requestId: request.requestId, target: describe(chain.slice(depth), pointer) });
        return;
      case "scroll":
        scroll(request);
        if (pointer) point(request);
        break;
      case "follow":
        cancelAnimationFrame(followed.timer);
        followed = { parts: request.parts, timer: 0, sent: "" };
        follow();
        return;
      case "show":
        first(request.selector)?.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
        return;
      case "watch":
        watched = request.comments;
        break;
      case "reveal": {
        const comment = watched.find(({ id }) => id === request.id);
        if (comment && !comment.isChanged && "points" in comment.target) {
          const [x, y] = comment.target.points[0]!;
          view.scrollTo({ left: x - view.innerWidth / 2, top: y - view.innerHeight / 2, behavior: "instant" });
        }
        const part = comment && find(comment);
        part?.element.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
        break;
      }
    }
    if (isOn) report();
  };
}
