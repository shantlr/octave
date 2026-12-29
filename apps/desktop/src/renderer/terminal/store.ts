import type { CloseTabResult, CommandDraft, CommandSummary, PortAnswer, PortHolder, RunResult, SavedCommand, TerminalPlace, TerminalSize, TerminalSpace, TerminalTab } from "@octave/contracts/terminal";
import { useEffect } from "react";
import { create } from "zustand";
import "./bridge.ts";

export interface TerminalRepository {
  id: string;
  name: string;
  path?: string;
}

/** Both kinds of start can need an answer about the port. */
type Start = { place: TerminalPlace; name: string } & ({ commandId: string } | { tabId: string });
export interface PortQuestion {
  start: Start;
  port: number;
  holder: PortHolder;
  problem: string | null;
  isBusy: boolean;
}

/** What the editor has in its fields. The parts of a port stay while there is none, so nothing that was chosen is lost. */
export interface CommandForm extends Omit<CommandDraft, "port"> {
  portText: string;
  passes: boolean;
  variable: string;
  mode: "default" | "free";
  busy: "ask" | "free";
}
export interface EditedCommand {
  place: TerminalPlace;
  repositoryName: string;
  /** `null` for a new one. */
  saved: SavedCommand | null;
}

interface TerminalState {
  /** Everything that is open, as the main process says. Undefined until it has. */
  spaces: readonly TerminalSpace[] | undefined;
  /** The chosen repository of each discussion. */
  repositories: Readonly<Record<string, string>>;
  /** The tab in front, for each place. */
  shown: Readonly<Record<string, string | undefined>>;
  /** Shells that were asked for and that the main process does not report yet. */
  starting: Readonly<Record<string, readonly string[]>>;
  problems: Readonly<Record<string, string>>;
  /** The person has just asked for a terminal, so the next screen takes the keyboard. */
  wantsFocus: boolean;
  /** The last list of each repository. */
  commands: Readonly<Record<string, readonly CommandSummary[]>>;
  /** A new command that is not saved yet, for each repository. Only Cancel and Save throw it away. */
  drafts: Readonly<Record<string, CommandForm>>;
  question: PortQuestion | undefined;
  closing: { tab: TerminalTab; programs: readonly string[] } | undefined;
  edited: EditedCommand | undefined;
}

export const useTerminalStore = create<TerminalState>(() => ({ spaces: undefined, repositories: {}, shown: {}, starting: {}, problems: {}, wantsFocus: false, commands: {}, drafts: {}, question: undefined, closing: undefined, edited: undefined }));
const { setState: set, getState: get } = useTerminalStore;

export const keyOf = ({ discussionId, repositoryId }: TerminalPlace) => `${discussionId} ${repositoryId}`;
const noTabs: readonly TerminalTab[] = [];
export const tabsOf = (spaces: readonly TerminalSpace[] | undefined, { discussionId, repositoryId }: TerminalPlace) => spaces?.find((space) => space.discussionId === discussionId && space.repositoryId === repositoryId)?.tabs ?? noTabs;

/** Before the main process has given it a name. It counts in the same way. */
const newTab = (id: string, name: string): TerminalTab => ({ id, commandId: null, name, command: null, status: "idle", code: null, programs: [], port: null, isEnding: false });
export function nextShellName(tabs: readonly TerminalTab[]) {
  const numbers = tabs.filter(({ commandId }) => commandId === null).map(({ name }) => Number(/\d+$/.exec(name)?.[0] ?? 1));
  return numbers.length === 0 ? "Shell" : `Shell ${Math.max(...numbers) + 1}`;
}

/** Everything in the line, with the shells that are just being started. */
export function withStarting(tabs: readonly TerminalTab[], starting: readonly string[] = []) {
  let all = tabs;
  for (const id of starting) if (!all.some((tab) => tab.id === id)) all = [...all, newTab(id, nextShellName(all))];
  return all;
}

const allOf = ({ spaces, starting }: TerminalState, place: TerminalPlace) => withStarting(tabsOf(spaces, place), starting[keyOf(place)]);

/** The next state of the main process. When the tab in front is gone, the one before it comes there. */
export function receive(state: TerminalState, spaces: readonly TerminalSpace[]): Partial<TerminalState> {
  const starting = Object.fromEntries(
    Object.entries(state.starting).map(([key, ids]) => {
      const there = spaces.find((space) => keyOf(space) === key)?.tabs ?? noTabs;
      return [key, ids.filter((id) => !there.some((tab) => tab.id === id))];
    }),
  );
  const shown = { ...state.shown };
  for (const space of state.spaces ?? []) {
    const key = keyOf(space);
    const now = withStarting(tabsOf(spaces, space), starting[key]);
    const id = shown[key];
    if (id === undefined || now.some((tab) => tab.id === id)) continue;
    const before = allOf(state, space).map((tab) => tab.id);
    const isThere = (other: string) => now.some((tab) => tab.id === other);
    shown[key] = before.slice(0, before.indexOf(id)).findLast(isThere) ?? before.slice(before.indexOf(id)).find(isThere);
  }
  return { spaces, starting, shown };
}

/** Once, for the whole window. */
export function useTerminalEvents() {
  useEffect(() => {
    const bridge = window.octaveTerminal;
    let hasEvent = false;
    const stop = bridge.onEvent((event) => {
      if (event.type !== "state") return;
      hasEvent = true;
      set((state) => receive(state, event.spaces));
    });
    bridge.getState().then(
      (spaces) => !hasEvent && set((state) => receive(state, spaces)),
      () => {},
    );
    return stop;
  }, []);
}

/** The size of the last screen, for a command that starts before its own is there. */
let lastSize: TerminalSize = { cols: 80, rows: 24 };
export const rememberSize = (size: TerminalSize) => void (lastSize = size);

const setProblem = (place: TerminalPlace, problem: string) => set(({ problems }) => ({ problems: { ...problems, [keyOf(place)]: problem } }));
export const clearProblem = (place: TerminalPlace) => setProblem(place, "");

export const chooseRepository = (discussionId: string, repositoryId: string) => set(({ repositories }) => ({ repositories: { ...repositories, [discussionId]: repositoryId } }));

export function showTab(place: TerminalPlace, id: string) {
  set(({ shown }) => ({ shown: { ...shown, [keyOf(place)]: id }, wantsFocus: true }));
}

/** Its screen starts it, because only that knows the size. */
export function newShell(place: TerminalPlace) {
  const id = crypto.randomUUID();
  const key = keyOf(place);
  set(({ starting }) => ({ starting: { ...starting, [key]: [...(starting[key] ?? []), id] } }));
  clearProblem(place);
  showTab(place, id);
}

export function shellRefused(place: TerminalPlace, id: string, message: string) {
  const key = keyOf(place);
  set((state) => {
    const starting = { ...state.starting, [key]: (state.starting[key] ?? []).filter((other) => other !== id) };
    return { starting, shown: { ...state.shown, [key]: withStarting(tabsOf(state.spaces, place), starting[key]).at(-1)?.id } };
  });
  setProblem(place, message);
}

const unavailable = (message: string) => ({ status: "unavailable" as const, message });

function settle(start: Start, result: RunResult) {
  if (result.status === "port-in-use") return set({ question: { start, port: result.port, holder: result.holder, problem: result.problem, isBusy: false } });
  set({ question: undefined });
  if (result.status === "started") showTab(start.place, result.tabId);
  if (result.status === "unavailable") setProblem(start.place, result.message);
}

async function begin(start: Start, answer: PortAnswer | null) {
  clearProblem(start.place);
  const bridge = window.octaveTerminal;
  const result = "tabId" in start ? bridge.restart(start.tabId, answer) : bridge.run(start.place, start.commandId, lastSize, answer);
  settle(start, await result.catch(() => unavailable("The command did not start. Try again.")));
}

/** Starts a saved command, or shows it when it runs already. */
export const runCommand = (place: TerminalPlace, { id, name }: Pick<CommandSummary, "id" | "name">) => begin({ place, name, commandId: id }, null);
export const restartTab = (place: TerminalPlace, { id, name }: TerminalTab) => begin({ place, name, tabId: id }, null);

export async function answerPort(answer: PortAnswer) {
  const { question } = get();
  if (!question || question.isBusy) return;
  set({ question: { ...question, isBusy: true } });
  await begin(question.start, answer);
}
export const dismissQuestion = () => set({ question: undefined });

export async function closeTab(tab: TerminalTab, isConfirmed = false) {
  set({ closing: undefined });
  const result: CloseTabResult = await window.octaveTerminal.close(tab.id, isConfirmed).catch(() => ({ status: "closed" as const }));
  if (result.status === "in-use") set({ closing: { tab, programs: result.programs } });
}
export const keepTab = () => set({ closing: undefined });

export function orderTabs(place: TerminalPlace, ids: readonly string[]) {
  // At once, or the tab would jump back until the main process has answered.
  set(({ spaces }) => ({ spaces: spaces?.map((space) => (keyOf(space) === keyOf(place) ? { ...space, tabs: space.tabs.toSorted((left, right) => ids.indexOf(left.id) - ids.indexOf(right.id)) } : space)) }));
  void window.octaveTerminal.order(place, [...ids]).catch(() => {});
}

export async function loadCommands(place: TerminalPlace) {
  const commands = await window.octaveTerminal.listCommands(place).catch(() => undefined);
  if (commands) set((state) => ({ commands: { ...state.commands, [place.repositoryId]: commands } }));
}

export const addCommand = (place: TerminalPlace, repositoryName: string) => set({ edited: { place, repositoryName, saved: null } });
export async function editCommand(place: TerminalPlace, repositoryName: string, id: string) {
  const saved = await window.octaveTerminal.getCommand(place, id).catch(() => null);
  if (saved) set({ edited: { place, repositoryName, saved } });
  else setProblem(place, "This command was deleted.");
}
export const closeEditor = () => set({ edited: undefined });

export const keepDraft = (repositoryId: string, form: CommandForm | undefined) =>
  set(({ drafts }) => {
    const { [repositoryId]: _, ...others } = drafts;
    return { drafts: form ? { ...others, [repositoryId]: form } : others };
  });

/** What a person would say runs, such as `Dev server :5173`. Empty while nothing does. A shell that waits does not count. */
export function describeRunning(spaces: readonly TerminalSpace[] | undefined, discussionIds: readonly string[]) {
  const tabs = (spaces ?? []).filter(({ discussionId }) => discussionIds.includes(discussionId)).flatMap((space) => space.tabs.filter(({ status }) => status === "running"));
  return tabs.map(({ commandId, name, programs, port }) => `${commandId === null ? programs.join(", ") || name : name}${port === null ? "" : ` :${port}`}`).join(", ");
}

export const useRunning = (discussionIds: readonly string[]) => useTerminalStore(({ spaces }) => describeRunning(spaces, discussionIds));
