import type { AgentSelection, Discussion, Project, ScenarioName } from "@octave/contracts";
import type { AgentRun, Step } from "./agent.ts";
import { designReply } from "./designs/sample-replies.ts";
import { sampleSelection } from "./sample-catalog.ts";

/** The same in every profile, so data that leaks from another profile shows up as a wrong value. */
export const fixtureIds = {
  oes: "project-oes",
  octave: "project-octave",
  checkout: "discussion-oes-checkout",
  diagnostics: "discussion-octave-diagnostics",
  checkoutSubmission: "submission-oes-checkout",
} as const;

export interface Scenario {
  projects: Project[];
  discussions: (Discussion & { draft?: string })[];
  /** Finished sample turns, written when the discussion is first created. */
  history?: { discussionId: string; turns: number };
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

export const scenarios: Record<ScenarioName, Scenario> = {
  empty: { projects: [], discussions: [], script: (run) => [...(designReply(run.prompt) ?? shortReply)] },
  "busy-workspace": workspace([...checkoutReply, permission]),
  /** 250 finished entries, then a live request in the same discussion. */
  "long-history": { ...workspace([...checkoutReply, permission]), history: { discussionId: fixtureIds.checkout, turns: 125 } },
  "interrupted-agent": workspace([...checkoutReply, permission, { type: "disconnected" }]),
};
