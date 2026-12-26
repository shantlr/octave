import type { Decision } from "@octave/contracts";
import type { BackendId, SessionEvent } from "../src/events.ts";

export interface LiveScenario {
  /** Each message is a new run. From the second one on, it continues the same session in a new process. */
  prompts: string[] | Record<BackendId, string[]>;
  decision?: Decision;
  /** Stops the agent when this first returns true. */
  cancelWhen?: (event: SessionEvent) => boolean;
  /** Kills the agent of the first message when this first returns true. */
  loseWhen?: (event: SessionEvent) => boolean;
}

/** One sentence to read, so a run stays small. */
export const note = "The sidebar shows two projects. Each project lists its open discussions, newest first.\n";

const isLongEnough = () => {
  let length = 0;
  return (event: SessionEvent) => event.type === "text" && (length += event.text.length) > 200;
};

const askFirst: Record<BackendId, string[]> = {
  "claude-code": ["Fetch https://example.com with your web tool and tell me the heading of the page. If you may not, say so in one sentence and stop."],
  codex: ["Use curl to get https://example.com and tell me the heading of the page. Ask for approval when you need the network."],
};

/** The sandbox stops this without a question, because the prompt does not leave room for one. */
const blocked = "Create the file hello.txt with the word hi in it. If you may not, say so in one sentence and stop.";

export const scenarios: Record<string, () => LiveScenario> = {
  discussion: () => ({ prompts: [
    "I would like users to enable notifications when something is done or needs me. Use only this sample project. Keep the reply under 100 words.",
    "When pressing New discussion maybe it should open a modal? Let's also add a keyboard shortcut. Keep it brief.",
    "Working feels stuck. Maybe we want something animated and the agent's recent activity. Keep it brief.",
    "Go implement it. Edit note.txt directly and ask for approval if needed. Keep it brief.",
  ] }),
  read: () => ({ prompts: ["Read note.txt and summarize it in one sentence."] }),
  resume: () => ({ prompts: ["Remember the word maple. Reply with one word: ok.", "Which word should you remember? Reply with that word only."] }),
  allow: () => ({ prompts: askFirst, decision: "allow" }),
  deny: () => ({ prompts: askFirst, decision: "deny" }),
  blocked: () => ({ prompts: [blocked] }),
  cancel: () => ({ prompts: ["Write about 600 words on how a calm sidebar helps people concentrate. Do not use any tool."], cancelWhen: isLongEnough() }),
  lose: () => ({ prompts: ["Write about 600 words on how a calm sidebar helps people concentrate. Do not use any tool."], loseWhen: isLongEnough() }),
  recover: () => ({ prompts: ["Write about 600 words on how a calm sidebar helps people concentrate. Do not use any tool.", "Your connection broke. In at most ten words: what were you writing about?"], loseWhen: isLongEnough() }),
};
