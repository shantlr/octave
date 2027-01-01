import type { AgentSelection, Discussion, Project, ScenarioName } from "@octave/contracts";
import type { AgentRun, Step } from "./agent.ts";
import { designReply } from "./designs/sample-replies.ts";
import { runIdFor } from "./ids.ts";
import type { SampleKnowledge } from "./memory/capture/store.ts";
import { sampleSelection } from "./sample-catalog.ts";

/** The same in every profile, so data that leaks from another profile shows up as a wrong value. */
export const fixtureIds = {
  oes: "project-oes",
  octave: "project-octave",
  reginald: "project-reginald",
  checkout: "discussion-oes-checkout",
  diagnostics: "discussion-octave-diagnostics",
  bookings: "discussion-reginald-bookings",
  checkoutSubmission: "submission-oes-checkout",
} as const;

export interface Scenario {
  projects: Project[];
  discussions: (Discussion & { draft?: string })[];
  /** Finished sample turns, written when the discussion is first created. */
  history?: { discussionId: string; turns: number };
  /** What the memory has already. */
  knowledge?: SampleKnowledge[];
  /** Sent once per profile. A restart finds the submission and does not send it again. */
  submission?: { discussionId: string; submissionId: string; text: string };
  /** The global default of a new profile. Without it, the user chooses before the first message. */
  defaultAgent?: AgentSelection;
  script: (run: AgentRun) => Step[];
}

const permission: Step = {
  type: "permission",
  title: "Run the checkout fixtures",
  detail: "pnpm test checkout-fixtures",
  allowed: [
    { type: "text", text: "\n\nThanks. This is a sample, so no command ran. " },
    { type: "text", text: "The next step would be to compare both fixture sets." },
    { type: "completed" },
  ],
  denied: [{ type: "text", text: "\n\nUnderstood. I'll leave the fixtures alone and describe the change instead." }, { type: "completed" }],
};

const checkoutReply: Step[] = [
  { type: "text", text: "Checkout needs to know the passenger type before it shows a price. " },
  { type: "text", text: "Existing fixtures have no type, " },
  { type: "text", text: "so I'd treat a missing type as an adult.\n\n" },
  { type: "text", text: "That keeps every saved booking valid. " },
  { type: "text", text: "Before I suggest the change, I'd like to run the fixtures that cover it." },
];

const shortReply: Step[] = [
  { type: "text", text: "Noted. " },
  { type: "text", text: "This reply comes from a script, " },
  { type: "text", text: "so nothing left this computer." },
  { type: "completed" },
];

function workspace(checkoutScript: Step[]): Scenario {
  return {
    projects: [
      { id: fixtureIds.oes, name: "OES", color: "#2f9482", agentOverride: null },
      { id: fixtureIds.octave, name: "Octave", color: "#6d5bd0", agentOverride: null },
    ],
    discussions: [
      { id: fixtureIds.checkout, title: "Passenger types", isTitleProvisional: false, homeProjectId: fixtureIds.oes, linkedProjectIds: [fixtureIds.octave], closedAt: null, agent: null },
      {
        id: fixtureIds.diagnostics,
        title: "Agent diagnostics",
        isTitleProvisional: false,
        homeProjectId: fixtureIds.octave,
        linkedProjectIds: [],
        closedAt: null,
        agent: null,
        draft: "Keep the last few events before a disconnect, ",
      },
    ],
    submission: {
      discussionId: fixtureIds.checkout,
      submissionId: fixtureIds.checkoutSubmission,
      text: "Some fares depend on the passenger type. What should checkout do with bookings that have none?",
    },
    defaultAgent: sampleSelection,
    script: (run) => [...(run.submissionId === fixtureIds.checkoutSubmission ? checkoutScript : (designReply(run.prompt) ?? shortReply))],
  };
}

const inOctave = { kind: "project", projectId: fixtureIds.octave } as const;
const settled = { kind: "decision", state: "active" } as const;
const said = (excerpt: string, discussionId: string = fixtureIds.diagnostics, entryId: string | null = null) => ({ discussionId, excerpt, entryId });

const knowledge: SampleKnowledge[] = [
  { ...settled, id: "history", scope: inOctave, topic: "History", kind: "preference", text: "Keep History reachable, below the main navigation.", source: said("History stays, but below the main navigation") },
  { ...settled, id: "order", scope: inOctave, topic: "Discussion order", text: "Discussions keep a stable order.", source: said("The order never jumps") },
  { ...settled, id: "activity", scope: inOctave, topic: "Discussion order", kind: "proposal", text: "Sort discussions by activity.", source: said("We could sort them by activity") },
  { id: "panel", scope: inOctave, topic: "Blocked work", kind: "proposal", state: "abandoned", text: "Show a panel called Needs you.", source: said("No panel for that") },
  { ...settled, id: "blocked", scope: inOctave, topic: "Blocked work", kind: "problem", text: "Nobody sees which agents wait for an answer.", source: said("I never see which agents wait") },
  { ...settled, id: "keys", scope: { kind: "personal" }, topic: "Keyboard", kind: "preference", text: "Cmd+Enter submits, Enter adds a line.", source: said("Always submit with Cmd+Enter") },
  // Its words belong to another project, so nobody may read them here.
  { ...settled, id: "compat", scope: { kind: "shared", projectIds: [fixtureIds.octave, fixtureIds.reginald] }, topic: "Bookings API", text: "A booking without a passenger type stays valid.", source: said("PRIVATE words from Reginald", fixtureIds.bookings) },
  { ...settled, id: "adult", scope: { kind: "project", projectId: fixtureIds.oes }, topic: "Passenger types", text: "A missing passenger type counts as an adult.", source: said("Some fares depend on the passenger type.", fixtureIds.checkout, `${runIdFor(fixtureIds.checkoutSubmission)}-request`) },
];

/** The busy workspace, after earlier discussions have settled a few things. */
function knownProject(): Scenario {
  const { projects, discussions, ...rest } = workspace([...checkoutReply, permission]);
  return {
    ...rest,
    projects: [...projects, { id: fixtureIds.reginald, name: "Reginald", color: "#c96f4a", agentOverride: null }],
    discussions: [...discussions, { id: fixtureIds.bookings, title: "Bookings", isTitleProvisional: false, homeProjectId: fixtureIds.reginald, linkedProjectIds: [], closedAt: null, agent: null }],
    knowledge,
  };
}

/** What earlier discussions settled about a project, with one topic that is too big to go along whole. Everything in it is invented. */
function knownTopics(): Scenario {
  const { projects, discussions, ...rest } = workspace([...shortReply]);
  const earlier = (id: string, title: string) => ({ id, title, isTitleProvisional: false, homeProjectId: fixtureIds.octave, linkedProjectIds: [], closedAt: "2026-01-20T10:00:00.000Z", agent: null });
  const record = (id: string, from: string, topic: string, text: string, excerpt: string, more: Partial<SampleKnowledge> = {}): SampleKnowledge => ({ ...settled, id, scope: inOctave, topic, text, source: said(excerpt, from), ...more });
  const rule = { kind: "preference", isLasting: true } as const;
  return {
    ...rest,
    projects,
    discussions: [...discussions, earlier("discussion-exports", "Export of diagnostics"), earlier("discussion-faster", "Faster exports"), earlier("discussion-print", "Print view")],
    knowledge: [
      record("r-keys", "discussion-print", "Keyboard", "Every action has a key.", "pls give everything a key", rule),
      record("r-light", "discussion-exports", "Colors", "Never tell states apart by color alone.", "some of us cannot see that red", rule),
      { ...record("r-units", fixtureIds.checkout, "Units", "Write sizes in megabytes.", "MB everywhere", rule), scope: { kind: "personal" } },
      record("d-layout", fixtureIds.diagnostics, "Log list", "The log list shows the newest line first.", "newest on top"),
      record("d-width", fixtureIds.diagnostics, "Log list", "Long log lines wrap and never scroll sideways.", "wrap them"),
      record("e-name", "discussion-exports", "Export", "An export is named after the discussion and the day.", "name + day is fine"),
      record("e-retry", "discussion-exports", "Export", "An export that was cut off goes on from the last finished file after a restart.", "dont start over"),
      record("e-folder", "discussion-exports", "Export", "Exports go to the folder that was chosen last.", "same folder as before"),
      record("e-order", "discussion-exports", "Export", "The files of an export keep the order of the discussions.", "keep the order"),
      record("e-cancel", "discussion-exports", "Export", "Cancelling asks first when more than half is done.", "ask me if its nearly done"),
      record("e-progress", "discussion-faster", "Export", "The progress counts files and not bytes.", "count files"),
      record("e-parallel", "discussion-faster", "Export", "Four files are written at the same time.", "4 at once is ok"),
      record("e-quiet", "discussion-faster", "Export", "A finished export shows no message when the window is in front.", "no popup pls"),
      record("e-slow", "discussion-faster", "Export", "The first file of an export takes several seconds.", "first one is really slow", { kind: "problem" }),
      record("p-margin", "discussion-print", "Print view", "Pages have a margin of two centimeters.", "2cm"),
      record("p-links", "discussion-print", "Print view", "Printed links show their address behind the text.", "show the address too"),
      record("p-cut", "discussion-print", "Print view", "Long code lines are cut off on paper.", "code is cut off when i print", { kind: "problem" }),
      record("p-idea", "discussion-print", "Print view", "Print two pages on one sheet.", "maybe 2 per sheet?", { state: "tentative" }),
    ],
  };
}

export const scenarios: Record<ScenarioName, Scenario> = {
  empty: { projects: [], discussions: [], script: (run) => [...(designReply(run.prompt) ?? shortReply)] },
  "busy-workspace": workspace([...checkoutReply, permission]),
  "project-knowledge": knownProject(),
  "knowledge-topics": knownTopics(),
  /** 250 finished entries, then a live request in the same discussion. */
  "long-history": { ...workspace([...checkoutReply, permission]), history: { discussionId: fixtureIds.checkout, turns: 125 } },
  "interrupted-agent": workspace([...checkoutReply, permission, { type: "disconnected" }]),
};
