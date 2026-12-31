/** Where something lies on its page, in CSS pixels from its upper left corner. */
export interface OutlineBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What someone can see or use on a page, as it was when its picture was taken. */
export interface OutlinePart {
  kind: "control" | "heading" | "region" | "text" | "image";
  /** What a person would call it, such as "Button". */
  role: string;
  /** Its label or its words. */
  name: string;
  /** What a control offers, such as the choices of a list. Two controls with another state work differently. */
  state: string;
  look: PartLook;
  selector: string;
  box: OutlineBox;
  /** The place in the list of the nearest part around it. */
  inside: number | null;
}

export interface PartLook {
  colors: string;
  text: string;
  spacing: string;
  edges: string;
}

export type PageOutline = OutlinePart[];

/** Something that differs between two versions of a page. */
export interface PageDifference {
  type: "gone" | "different" | "renamed" | "added" | "moved" | "look";
  text: string;
  /** Where to look. For something that is gone, that is the earlier page. */
  on: "before" | "after";
  selector: string;
  box: OutlineBox;
}

export const outlineLimits = { parts: 700, name: 80, state: 400, look: 200, selector: 2000, differences: 12 } as const;

const kinds = ["control", "heading", "region", "text", "image"];
const looks = { colors: "Colors", text: "Text size or weight", spacing: "Spacing", edges: "Borders or corners" } as const;

/** Undefined when it is no outline. The page belongs to an agent, so nothing in it is taken as it is. */
export function parseOutline(value: unknown): PageOutline | undefined {
  if (!Array.isArray(value) || value.length > outlineLimits.parts) return undefined;
  const isText = (text: unknown, limit: number) => typeof text === "string" && text.length <= limit;
  const isSize = (size: unknown) => typeof size === "number" && Number.isFinite(size);
  const isPart = (part: OutlinePart, index: number) =>
    typeof part === "object" && part !== null && kinds.includes(part.kind) && isText(part.role, outlineLimits.name) && isText(part.name, outlineLimits.name) && isText(part.state, outlineLimits.state) && isText(part.selector, outlineLimits.selector)
    && typeof part.look === "object" && part.look !== null && Object.keys(looks).every((key) => isText(part.look[key as keyof PartLook], outlineLimits.look))
    && typeof part.box === "object" && part.box !== null && [part.box.x, part.box.y, part.box.width, part.box.height].every(isSize)
    && (part.inside === null || (Number.isInteger(part.inside) && part.inside >= 0 && part.inside < index));
  return (value as OutlinePart[]).every(isPart) ? (value as PageOutline) : undefined;
}

const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const isAlike = (one: OutlinePart, other: OutlinePart) => one.kind === other.kind && plain(one.name) === plain(other.name);
const isNear = (one: number, other: number) => Math.abs(one - other) <= 4;
const isInPlace = (one: OutlinePart, other: OutlinePart) => one.selector === other.selector || (isNear(one.box.x, other.box.x) && isNear(one.box.width, other.box.width) && isNear(one.box.height, other.box.height));

/** Pairs what is still there. The same words at the same place go first, so that one of several equal buttons keeps its own partner. */
function pair(before: PageOutline, after: PageOutline) {
  const partner = new Map<number, number>();
  const taken = new Set<number>();
  const match = (fits: (one: OutlinePart, other: OutlinePart) => boolean) => {
    before.forEach((part, index) => {
      if (partner.has(index)) return;
      const found = after.findIndex((other, at) => !taken.has(at) && fits(part, other));
      if (found < 0) return;
      partner.set(index, found);
      taken.add(found);
    });
  };
  match((one, other) => isAlike(one, other) && one.selector === other.selector);
  match((one, other) => isAlike(one, other) && one.role === other.role);
  match(isAlike);
  const kept = new Set(partner.keys());
  // Other words on the same thing.
  match((one, other) => one.kind === other.kind && one.role === other.role && one.selector === other.selector);
  return { partner, taken, kept };
}

/** Those that keep their order. Whatever is left has moved. */
function inOrder(places: number[]) {
  const best: number[] = [];
  const from: number[] = [];
  places.forEach((place, index) => {
    const candidates = places.slice(0, index).map((other, at) => (other < place ? best[at]! : 0));
    best[index] = Math.max(0, ...candidates) + 1;
    from[index] = best[index] === 1 ? -1 : candidates.indexOf(best[index] - 1);
  });
  const kept = new Set<number>();
  for (let at = best.indexOf(Math.max(0, ...best)); at >= 0; at = from[at]!) kept.add(at);
  return kept;
}

/** Whether so little stayed that a list of every difference would help nobody. */
export function isRedesigned(before: PageOutline, after: PageOutline) {
  const { partner, kept } = pair(before, after);
  const stayed = [...kept].filter((index) => isInPlace(before[index]!, after[partner.get(index)!]!));
  return before.length > 0 && stayed.length < before.length / 2;
}

/**
 * What differs and nobody told. For a redesigned page, that is only what disappeared or works differently.
 * `told` are the words of the agent about its changes.
 */
export function findDifferences(before: PageOutline, after: PageOutline, told: readonly string[], isRedesign: boolean): { differences: PageDifference[]; more: number } {
  const { partner, taken, kept } = pair(before, after);
  const said = ` ${told.map(plain).join(" ")} `;
  const isTold = (part: OutlinePart) => part.name !== "" && plain(part.name) !== "" && said.includes(` ${plain(part.name)} `);
  const quote = ({ name, role }: OutlinePart) => (name === "" ? role : `“${name}”`);
  const differences: PageDifference[] = [];
  const add = (type: PageDifference["type"], text: string, on: "before" | "after", { selector, box }: OutlinePart) => differences.push({ type, text, on, selector, box });
  const isInside = (outline: PageOutline, part: OutlinePart, set: ReadonlySet<OutlinePart>) => {
    for (let at = part.inside; at !== null; at = outline[at]!.inside) if (set.has(outline[at]!)) return true;
    return false;
  };
  /** What belongs to a part that the agent named is told with it. A control that went away still needs its own word. */
  const named = (outline: PageOutline) => new Set(outline.filter((part) => part.kind === "region" && plain(part.name) !== "" && told.some((words) => plain(words) === plain(part.name))));
  const [namedBefore, namedAfter] = [named(before), named(after)];
  const isCovered = (outline: PageOutline, part: OutlinePart) => isInside(outline, part, outline === before ? namedBefore : namedAfter);
  /** Words that only stand in another sentence now are not gone. */
  const everything = ` ${after.map(({ name }) => plain(name)).join(" ")} `;
  const isElsewhere = (part: OutlinePart) => part.kind !== "control" && plain(part.name) !== "" && everything.includes(` ${plain(part.name)} `);

  const missing = before.filter((part, index) => !partner.has(index) && (!isRedesign || part.kind !== "text") && !isElsewhere(part));
  // On a redesigned page, a control with other words can still be the same one. It does what the earlier words say.
  const isRenamed = (part: OutlinePart) => part.kind !== "region" && after.some((other, at) => !taken.has(at) && other.kind === part.kind && other.role === part.role && plain(part.name) !== "" && (` ${plain(other.name)} `.includes(` ${plain(part.name)} `) || ` ${plain(part.name)} `.includes(` ${plain(other.name) || "\0"} `)));
  const gone = new Set(missing.filter((part) => !isRenamed(part)));
  for (const part of gone) if (!isInside(before, part, gone) && !isTold(part) && (part.kind === "control" || !isCovered(before, part))) add("gone", `${quote(part)} is gone`, "before", part);

  before.forEach((part, index) => {
    const at = partner.get(index);
    if (at === undefined || part.kind !== "control") return;
    const now = after[at]!;
    if (!kept.has(index) || (part.role === now.role && part.state === now.state) || isTold(part)) return;
    add("different", part.role === now.role ? `${quote(now)} works differently` : `${quote(now)} is a ${now.role.toLowerCase()} instead of a ${part.role.toLowerCase()}`, "after", now);
  });

  // Its words changed, and with them what it does.
  before.forEach((part, index) => {
    const at = partner.get(index);
    if (at === undefined || kept.has(index) || part.kind === "image" || (isRedesign && part.kind !== "control")) return;
    const now = after[at]!;
    if (!isTold(part) && !isTold(now) && (part.kind === "control" || !isCovered(after, now))) add("renamed", `${quote(part)} is now ${quote(now)}`, "after", now);
  });

  if (!isRedesign) {
    const fresh = new Set(after.filter((_, at) => !taken.has(at)));
    for (const part of fresh) if (!isInside(after, part, fresh) && !isTold(part) && !isCovered(after, part)) add("added", `${quote(part)} is new`, "after", part);

    const pairs = before.flatMap((part, index) => (kept.has(index) && part.kind !== "region" ? [partner.get(index)!] : []));
    const still = inOrder(pairs);
    const moved = new Set(pairs.filter((_, at) => !still.has(at)).map((at) => after[at]!));
    for (const part of moved) if (!isInside(after, part, moved) && !isTold(part) && !isCovered(after, part)) add("moved", `${quote(part)} moved`, "after", part);

    for (const [key, name] of Object.entries(looks) as [keyof PartLook, string][]) {
      const changed = before.flatMap((part, index) => {
        const now = after[partner.get(index) ?? -1];
        return now && part.look[key] !== now.look[key] && !isTold(now) && !isCovered(after, now) ? [now] : [];
      });
      const all = new Set(changed);
      const outer = changed.filter((part) => !isInside(after, part, all));
      if (outer[0]) add("look", outer.length === 1 ? `${name} of ${quote(outer[0])} changed` : `${name} changed in ${outer.length} places`, "after", outer[0]);
    }
  }
  return { differences: differences.slice(0, outlineLimits.differences), more: Math.max(0, differences.length - outlineLimits.differences) };
}

/** The part that an agent named by its label. */
export function findPart(outline: PageOutline, name: string) {
  const wanted = plain(name);
  if (wanted === "") return undefined;
  const found = outline.filter((part) => plain(part.name) === wanted);
  return found.find(({ kind }) => kind === "region") ?? found[0];
}

/** Whether everything in a named part is as before. Undefined when it cannot be compared. */
export function isPartSame(before: PageOutline, after: PageOutline, name: string) {
  const [one, other] = [findPart(before, name), findPart(after, name)];
  if (!one || !other) return one === other ? undefined : false;
  const contentsOf = (outline: PageOutline, root: OutlinePart) => {
    const at = outline.indexOf(root);
    const own = new Set([at]);
    outline.forEach((part, index) => part.inside !== null && own.has(part.inside) && own.add(index));
    return JSON.stringify([...own].map((index) => outline[index]!).map(({ kind, role, name: words, state, look }) => [kind, role, words, state, look]));
  };
  return contentsOf(before, one) === contentsOf(after, other);
}
