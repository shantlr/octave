/** What a start of the core works on, in this order. Afterwards it takes commands, and the rest happens in the background. */
export const startupStages = ["storage", "services", "recovery"] as const;
export type StartupStage = (typeof startupStages)[number];
