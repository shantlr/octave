import type { PageTweaks } from "@octave/contracts";

/**
 * Puts the settings of the person onto the root of a mockup. It runs inside the frame, at the end of the page.
 * What a former setting changed and the next one does not mention goes back to what the page had.
 */
export function createTweaker(view: Window) {
  const root = view.document.documentElement;
  const before = { attributes: new Map<string, string | null>(), variables: new Map<string, string>() };
  return ({ attributes, variables }: PageTweaks) => {
    for (const name of Object.keys(attributes)) if (!before.attributes.has(name)) before.attributes.set(name, root.getAttribute(name));
    for (const name of Object.keys(variables)) if (!before.variables.has(name)) before.variables.set(name, root.style.getPropertyValue(name));
    for (const [name, original] of before.attributes) {
      const next = attributes[name] ?? original;
      if (next === null) root.removeAttribute(name);
      else if (root.getAttribute(name) !== next) root.setAttribute(name, next);
    }
    for (const [name, original] of before.variables) {
      const next = variables[name] ?? original;
      if (next === "") root.style.removeProperty(name);
      else root.style.setProperty(name, next);
    }
    // For a page that draws with a script.
    view.dispatchEvent(new Event("tweak"));
  };
}
