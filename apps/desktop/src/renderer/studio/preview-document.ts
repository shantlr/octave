import { maxDesignTitleLength } from "@octave/contracts";

/** For every page that Octave shows or exports. Markup can add policies but never lift this one. */
const policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; base-uri 'none'; form-action 'none'";

/** Things that load, run or lead elsewhere. A template could carry any of them past this check. */
const unwanted = "link, base, meta[http-equiv], iframe, frame, object, embed, template";
const fileAttributes = ["src", "srcset", "poster", "background", "data", "href", "xlink:href"];
const isInside = (address: string) => /^\s*(?:data:|#)/i.test(address);

export interface PreparedDesign {
  /** For the frame of the preview. */
  preview: string;
  /** The same page as a file. */
  file: string;
  /** How much of it was left out. */
  scripts: number;
  files: number;
}

/**
 * Makes a page that needs nothing from outside. The sandbox of the frame and the policy are what protects Octave.
 * This pass is for the person: a link cannot replace the preview with an error, and the page can say what is missing.
 */
export function prepareDesign(html: string): PreparedDesign {
  const page = new DOMParser().parseFromString(html, "text/html");
  let scripts = 0;
  let files = 0;

  for (const element of page.querySelectorAll("script")) {
    element.remove();
    scripts += 1;
  }
  for (const element of page.querySelectorAll(unwanted)) {
    if (element.matches("link[href], iframe[src], frame[src], object[data], embed[src]")) files += 1;
    element.remove();
  }
  // Its content is what a page without scripts shows.
  for (const element of page.querySelectorAll("noscript")) element.replaceWith(...element.childNodes);

  const withoutFiles = (css: string) =>
    css
      .replace(/@import\s+(?:url\([^)]*\)|"[^"]*"|'[^']*')[^;]*;?/gi, () => {
        files += 1;
        return "";
      })
      .replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi, (whole, ...parts: (string | undefined)[]) => {
        if (isInside(parts[0] ?? parts[1] ?? parts[2] ?? "")) return whole;
        files += 1;
        return "none";
      });

  for (const element of page.querySelectorAll("*")) {
    if (element.localName === "style") element.textContent = withoutFiles(element.textContent);
    const isLink = element.localName === "a" || element.localName === "area";
    for (const { name, value } of [...element.attributes]) {
      if (/^on/i.test(name)) {
        element.removeAttribute(name);
        scripts += 1;
      } else if (name === "style") element.setAttribute(name, withoutFiles(value));
      else if (name === "ping" || (isLink && name.endsWith("href") && /^\s*javascript:/i.test(value))) element.removeAttribute(name);
      else if (!isLink && fileAttributes.includes(name) && !isInside(value)) {
        element.removeAttribute(name);
        files += 1;
      }
    }
    if (!isLink) continue;
    const address = element.getAttribute("href") ?? element.getAttribute("xlink:href");
    // The frame may not open windows, so such a link does nothing. Without this, it would take the place of the page.
    if (address === null || address.startsWith("#")) element.removeAttribute("target");
    else element.setAttribute("target", "_blank");
  }

  const add = (name: string, attributes: Record<string, string>) => {
    const element = page.createElement(name);
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
    page.head.prepend(element);
    return element;
  };
  const write = () => `<!doctype html>\n${page.documentElement.outerHTML}`;
  add("meta", { "http-equiv": "x-dns-prefetch-control", content: "off" });
  add("meta", { "http-equiv": "Content-Security-Policy", content: policy });
  add("meta", { charset: "utf-8" });
  const file = write();
  // Keeps links to a part of the page inside it. A relative address leads nowhere, instead of to a file of Octave.
  add("base", { href: "about:srcdoc" });
  return { preview: write(), file, scripts, files };
}

export function designTitle(html: string) {
  const page = new DOMParser().parseFromString(html, "text/html");
  const title = [page.title, page.querySelector("h1")?.textContent ?? ""].map((text) => text.replace(/[\s\0]+/g, " ").trim()).find((text) => text !== "");
  return (title ?? "Untitled design").slice(0, maxDesignTitleLength).trim();
}

/** Only letters, digits and hyphens, so it cannot name a folder. */
export function designFileName(title: string, label: string) {
  const name = title.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return `${name ? `${name}-` : ""}${label}.html`;
}
