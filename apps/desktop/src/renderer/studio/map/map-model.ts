import type { DesignRevision, FlowStep, PlannedScreen, ScreenQuestion } from "@octave/contracts";
import { screenSizes } from "@octave/contracts";
import type { Designs } from "../studio-state.ts";

/** One screen of the feature. It is on the map once, however many flows it belongs to. */
export interface MapScreen {
  id: string;
  name: string;
  purpose: string;
  device: "desktop" | "phone";
  size: { width: number; height: number };
  /** It pictures a step of the flow as it is. Nobody reviews or approves it. */
  isContext: boolean;
  /** Set while it has no page. */
  planned?: PlannedScreen;
  /** The version that goes on for now. */
  main?: DesignRevision;
  /** Others that the person still compares with it. */
  variants: DesignRevision[];
  /** What was set aside, newest first. */
  aside: DesignRevision[];
  /** One of those, opened at full size. */
  unfolded?: DesignRevision;
  /** An older revision than the shown one, which is what Handoff would take. */
  approved?: DesignRevision;
  question?: ScreenQuestion;
}

export interface MapLink {
  from: string;
  to: string;
  text: string;
  /** `down` leads to a branch beneath, `side` around another one in between, and `into` down to the lane of another flow. */
  kind: "right" | "down" | "side" | "into";
  flow: string;
}

/** Screens beside each other at the same height. */
export interface MapChain {
  lane: number;
  column: number;
  screens: string[];
  /** It hangs beneath that screen. Any other stands at the top of its lane. */
  parent?: string;
}

export interface MapLane {
  /** Undefined for screens without a flow, when there is nothing else. */
  name: string | undefined;
  /** Whether it can be shown alone. */
  isFlow: boolean;
  /** Where the flow comes from, when that is a screen of another lane. Its name then stands beneath that screen. */
  start?: string;
  /** All of its screens in order, when arrows alone do not tell that. */
  path?: string[];
  column: number;
}

export interface MapModel {
  screens: MapScreen[];
  lanes: MapLane[];
  chains: MapChain[];
  links: MapLink[];
  /** By screen: the flow whose name stands above it. */
  titles: Map<string, string>;
  /** By screen: where each flow goes on that an arrow would have to cross the map for. */
  joins: Map<string, { to: string; flow: string }[]>;
  /** By screen: what comes before it, in the same case. */
  origins: Map<string, string>;
  flowsOf: Map<string, string[]>;
  /** Every screen once, in the order in which someone walks through the flows, or through one of them. */
  walk: (flow?: string) => string[];
  find: (id: string | undefined) => MapScreen | undefined;
  /** The screen of a version, and whether that version is on the map now. */
  screenOf: (revisionId: string | undefined) => MapScreen | undefined;
  /** The screen whose files are in this folder below `studio`. */
  inFolder: (folder: string) => MapScreen | undefined;
}

/** What someone opened on the map. */
export interface MapView {
  /** By screen, the version that was set aside and is shown at full size. */
  unfolded?: Readonly<Record<string, string | undefined>> | undefined;
}

/** Screens without a flow have no order that a long row would show. */
const perRow = 5;

/** The versions of a screen that lie at full size beneath each other. */
export const versionsOf = ({ main, variants, unfolded }: MapScreen) => [...(main ? [main] : []), ...variants, ...(unfolded ? [unfolded] : [])];

const folderOf = (revision: DesignRevision) => revision.studio?.path.split("/")[0];

function screensOf(designs: Designs, planned: PlannedScreen[], unfolded: MapView["unfolded"] = {}): MapScreen[] {
  const age = new Map(designs.screens.flatMap(({ options }) => options).map((revision) => [revision, revision.createdAt]));
  const byAge = (one: DesignRevision, other: DesignRevision) => (age.get(other)! > age.get(one)! ? 1 : -1);
  const made = designs.screens.map(({ id, options, root, approved, isContext }): MapScreen => {
    // Pages from before something was proposed are no alternative to the proposal. A review compares with them.
    const counts = (revision: DesignRevision) => isContext || !designs.isContext(revision);
    const directions = designs.directions.flatMap((direction) => {
      const own = direction.revisions.filter((revision) => options.includes(revision) && counts(revision));
      return own.length > 0 ? [{ id: direction.id, own, shown: own.findLast(({ isSetAside }) => !isSetAside) }] : [];
    });
    const trial = options.find((revision) => revision.id === root.trial && !revision.isSetAside && counts(revision));
    const chosen = trial ?? approved;
    const first = directions.find((direction) => direction.id === chosen?.directionId && direction.shown) ?? directions.find(({ shown }) => shown) ?? directions.find((direction) => direction.id === root.directionId) ?? directions[0]!;
    const main = trial ?? first.shown ?? first.own.at(-1)!;
    const variants = directions.flatMap((direction) => (direction !== first && direction.shown ? [direction.shown] : []));
    const aside = directions
      .flatMap((direction) => {
        const shown = direction === first ? main : direction.shown;
        // Older revisions of a line are its history, and only the focused mode shows them.
        return shown ? direction.own.filter((revision) => revision.isSetAside && revision.number > shown.number) : direction.own.slice(-1);
      })
      .sort(byAge);
    const opened = aside.find((revision) => revision.id === unfolded[id]);
    const about = [main, ...options.toReversed()].map((revision) => revision.about);
    const device = main.about?.device ?? "desktop";
    const isOlder = approved && approved !== main && !variants.includes(approved);
    return {
      id,
      name: about.find((each) => each?.screen)?.screen ?? root.title,
      purpose: about.find((each) => each?.purpose)?.purpose ?? "",
      device,
      size: screenSizes[device],
      isContext,
      main,
      variants,
      aside: aside.filter((revision) => revision !== opened),
      ...(opened && { unfolded: opened }),
      ...(isOlder && { approved }),
      ...(!isContext && main.about?.review?.question && { question: main.about.review.question }),
    };
  });
  const folders = new Set(designs.screens.flatMap(({ options }) => options.map(folderOf)));
  const open = planned.filter(({ id }) => !folders.has(id)).map((screen): MapScreen => ({
    id: `planned:${screen.id}`, name: screen.title, purpose: screen.purpose ?? "", device: screen.device ?? "desktop", size: screenSizes[screen.device ?? "desktop"], isContext: screen.role === "context", planned: screen, variants: [], aside: [],
    ...(screen.question && { question: screen.question }),
  }));
  return [...made, ...open];
}

type Step = FlowStep & { id: string };

/** Every flow with its screens in order, and the screens that are in none. */
function flowsIn(designs: Designs, planned: PlannedScreen[], screens: MapScreen[]) {
  const flows = new Map<string, Step[]>();
  const loose: string[] = [];
  const add = (name: string, step: Step) => flows.set(name, [...(flows.get(name) ?? []), step]);
  // Without anything known about it, a screen gets one step in a flow that nobody named.
  const isUnnamed = ({ name, action, change }: FlowStep) => name === "Flow" && action === "" && change === "";
  const real = designs.flows.map(({ name, steps }) => ({ name, steps: steps.filter((step) => !isUnnamed(step)) }));
  for (const { name, steps } of real) for (const { id, order, action, change, after, via, rank } of steps) add(name, { id, name, order: rank ?? order, action, change, ...(after && { after }), ...(via && { via }) });
  for (const screen of planned) for (const step of screen.flows) if (screens.some(({ id }) => id === `planned:${screen.id}`)) add(step.name, { ...step, id: `planned:${screen.id}` });
  for (const steps of flows.values()) steps.sort((a, b) => a.order - b.order);
  const known = new Set([...flows.values()].flat().map(({ id }) => id));
  for (const { id } of screens) if (!known.has(id)) loose.push(id);
  return { flows, loose };
}

const built = new WeakMap<Designs, { unfolded: MapView["unfolded"]; model: MapModel }>();

/** The same map as long as nothing about it has changed. */
export function mapOf(designs: Designs, { unfolded }: MapView = {}): MapModel {
  const known = built.get(designs);
  if (known && known.unfolded === unfolded) return known.model;
  const model = buildMap(designs, { unfolded });
  built.set(designs, { unfolded, model });
  return model;
}

function buildMap(designs: Designs, view: MapView): MapModel {
  const { planned } = designs;
  const screens = screensOf(designs, planned, view.unfolded);
  const byId = new Map(screens.map((screen) => [screen.id, screen]));
  const byFolder = new Map<string, string>();
  for (const { id, options } of designs.screens) for (const revision of options) if (revision.studio) byFolder.set(folderOf(revision)!, id);
  for (const screen of screens) if (screen.planned) byFolder.set(screen.planned.id, screen.id);
  const { flows, loose } = flowsIn(designs, planned, screens);

  const lanes: MapLane[] = [];
  const chains: MapChain[] = [];
  const links: MapLink[] = [];
  const titles = new Map<string, string>();
  const joins: MapModel["joins"] = new Map();
  const origins: MapModel["origins"] = new Map();
  const flowsOf: MapModel["flowsOf"] = new Map();
  const place = new Map<string, { chain: MapChain; column: number }>();
  const put = (chain: MapChain, id: string) => {
    place.set(id, { chain, column: chain.column + chain.screens.length });
    chain.screens.push(id);
  };
  const covers = (chain: MapChain, column: number) => column >= chain.column && column < chain.column + chain.screens.length;
  const isLinked = (from: string, to: string) => links.some((link) => link.from === from && link.to === to);
  const link = (from: string, to: string, text: string, kind: MapLink["kind"], flow: string) => {
    if (!isLinked(from, to)) links.push({ from, to, text, kind, flow });
  };
  /** Whether a line can go straight down from a screen into a new lane. */
  const isFreeBelow = (id: string) => {
    const { chain, column } = place.get(id)!;
    return chains.every((other) => other === chain || !covers(other, column) || other.lane < chain.lane || (other.lane === chain.lane && chains.indexOf(other) < chains.indexOf(chain)));
  };

  for (const [name, steps] of flows) {
    for (const { id } of steps) flowsOf.set(id, [...(flowsOf.get(id) ?? []), name]);
    const lane = lanes.length;
    const originOf = ({ id, after }: Step) => {
      const origin = after === undefined ? undefined : byFolder.get(after);
      return origin !== id && steps.some((step) => step.id === origin) ? origin : undefined;
    };
    const spine = steps.filter((step) => !originOf(step));
    const own: MapLane = { name, isFlow: true, column: 0 };
    let runs = 0;
    let isPlain = true;
    let next = 0;
    let current: MapChain | undefined;
    const start = (from: Step | undefined, step: Step, text: string) => {
      runs += 1;
      const before = from && place.get(from.id);
      const free = from !== undefined && isFreeBelow(from.id);
      const chain: MapChain = { lane, column: Math.max(next, before ? before.column + 1 : 0), screens: [] };
      if (runs === 1) {
        if (from && before) {
          own.start = from.id;
          own.column = chain.column - 1;
          if (free) link(from.id, step.id, text, "into", name);
        } else titles.set(step.id, name);
      } else {
        isPlain = false;
        if (from) origins.set(step.id, from.id);
      }
      chains.push(chain);
      return chain;
    };

    spine.forEach((step, index) => {
      const before = spine[index - 1];
      if (place.has(step.id)) {
        current = undefined;
        if (!before) return;
        const wasNew = place.get(before.id)!.chain.lane === lane;
        // An arrow across the map would hide more than it says.
        if (wasNew) joins.set(before.id, [...(joins.get(before.id) ?? []), { to: step.id, flow: name }]);
        else isPlain = false;
        return;
      }
      const text = step.via ?? before?.action ?? "";
      if (current && before) link(before.id, step.id, text, "right", name);
      else current = start(before, step, text);
      put(current, step.id);
      next = Math.max(next, current.column + current.screens.length);
    });

    for (const step of steps) {
      const from = originOf(step);
      if (from === undefined) continue;
      const text = step.via ?? "";
      if (place.has(step.id)) {
        if (place.has(from) && !isLinked(from, step.id)) joins.set(from, [...(joins.get(from) ?? []), { to: step.id, flow: name }]);
        continue;
      }
      const parent = place.get(from);
      const isHere = parent?.chain.lane === lane;
      if (!parent || !isHere) {
        const chain = start(steps.find(({ id }) => id === from && parent), step, text);
        put(chain, step.id);
        next = Math.max(next, chain.column + 1);
        continue;
      }
      const isLast = parent.chain.screens.at(-1) === from;
      const hasRoom = chains.every((other) => other === parent.chain || other.lane !== lane || other.parent !== undefined || parent.chain.parent !== undefined || !covers(other, parent.column + 1));
      if (isLast && hasRoom) {
        link(from, step.id, text, "right", name);
        put(parent.chain, step.id);
        if (parent.chain.parent === undefined) next = Math.max(next, parent.column + 2);
        continue;
      }
      const isDirect = !chains.some((other) => other.lane === lane && chains.indexOf(other) > chains.indexOf(parent.chain) && covers(other, parent.column));
      const chain: MapChain = { lane, column: parent.column, screens: [], parent: from };
      chains.push(chain);
      put(chain, step.id);
      link(from, step.id, text, isDirect ? "down" : "side", name);
    }
    const shared = spine.filter(({ id }) => place.get(id)!.chain.lane !== lane).length;
    if (lane > 0 && (runs === 0 || !isPlain || shared > 2)) own.path = steps.map(({ id }) => id);
    lanes.push(own);
  }

  if (loose.length > 0) {
    const lane = lanes.length;
    lanes.push({ name: lane > 0 ? "Other screens" : undefined, isFlow: false, column: 0 });
    for (let at = 0; at < loose.length; at += perRow) {
      const row = loose.slice(at, at + perRow);
      const chain: MapChain = { lane, column: 0, screens: [], ...(at > 0 && { parent: loose[at - perRow]! }) };
      chains.push(chain);
      for (const id of row) put(chain, id);
    }
    if (lane > 0) titles.set(loose[0]!, "Other screens");
  }

  const stepsOf = [...flows].map(([name, steps]) => ({ name, ids: steps.map(({ id }) => id) }));
  const order = chains.flatMap((chain) => chain.screens);
  return {
    screens: order.map((id) => byId.get(id)!),
    lanes, chains, links, titles, joins, origins, flowsOf,
    walk: (flow) => stepsOf.find(({ name }) => name === flow)?.ids ?? [...new Set([...stepsOf.flatMap(({ ids }) => ids), ...loose])],
    inFolder: (folder) => byId.get(byFolder.get(folder) ?? ""),
    find: (id) => (id === undefined ? undefined : byId.get(id)),
    screenOf: (revisionId) => {
      const screen = revisionId === undefined ? undefined : designs.screens.find(({ options }) => options.some(({ id }) => id === revisionId));
      return screen && byId.get(screen.id);
    },
  };
}
