import type { AgentCatalog, AgentSelection } from "@octave/contracts";

const levels = [
  { id: "low", name: "Low" },
  { id: "high", name: "High" },
];

/** Made up, and named so that nobody takes it for a provider. Covers each shape a real catalog can have. */
export const sampleCatalog: AgentCatalog = {
  backends: [
    {
      id: "sample",
      name: "Sample agent",
      kind: "sample",
      availability: { status: "available" },
      models: [
        { id: "sample-brief", name: "Brief", thinkingLevels: [] },
        { id: "sample-detailed", name: "Detailed", thinkingLevels: levels },
      ],
      thinkingLevels: levels,
      defaults: { modelId: "sample-detailed", thinkingId: "low" },
    },
    {
      id: "sample-plain",
      name: "Sample without options",
      kind: "sample",
      availability: { status: "available" },
      models: [],
      thinkingLevels: [],
      defaults: { modelId: null, thinkingId: null },
    },
    {
      id: "sample-missing",
      name: "Sample not installed",
      kind: "sample",
      availability: { status: "unavailable", reason: "not-installed" },
      models: [],
      thinkingLevels: [],
      defaults: { modelId: null, thinkingId: null },
    },
  ],
};

export const sampleSelection: AgentSelection = { backendId: "sample", modelId: null, thinkingId: null };
