import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AcpConnector, type AcpConnectorOptions } from "./connector.ts";
import { readRecording } from "./recording.ts";
import { replay } from "./replay.ts";

/** Real agents as they were recorded. Words in the message choose the recording, and everything else gets a short answer. A handoff before the message does not count. */
export function replayConnector(recordings: string, options: Omit<AcpConnectorOptions, "start" | "source">, pace = 1) {
  const choose = (prompt: string) => (/\b(allow|permission)\b/i.test(prompt) ? "allow" : /\bdeny\b/i.test(prompt) ? "deny" : /\blose\b/i.test(prompt) ? "lose" : /\blong\b/i.test(prompt) ? "cancel" : "read");
  const connector = new AcpConnector({
    ...options,
    source: "replay",
    start: ({ backendId, isIsolated }, cwd, run) => {
      const name = run === undefined ? "options" : isIsolated ? "brief" : run.session.providerSessionId === null ? choose(run.prompt.split("The person now writes:").at(-1)!) : "resume-2";
      return replay(readRecording(readFileSync(join(recordings, `${backendId}-${name}.jsonl`), "utf8")), cwd, { pace, acceptAnyChoice: true });
    },
  });
  connector.canResearchDraft = () => false;
  const canIsolate = connector.canIsolate.bind(connector);
  // A draft can be played only when one was recorded with `pnpm live:brief --save`.
  connector.canIsolate = (backendId) => canIsolate(backendId) && existsSync(join(recordings, `${backendId}-brief.jsonl`));
  return connector;
}
