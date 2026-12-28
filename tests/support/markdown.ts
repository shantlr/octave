import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readRecording, writeRecording, type Frame } from "../../packages/agent-acp/src/recording.ts";
import { repositoryRoot } from "../../tools/launch.ts";

const source = join(repositoryRoot, "packages/agent-acp/recordings");
const fence = "```";

/** Everything a reply can contain, with content that must stay harmless. */
export const richReply = `# Passenger types in checkout

Bookings without a type should count as **adults**. That keeps saved bookings valid, and \`fareFor()\` needs *one* change.

## What changes

1. Read the type from the booking.
2. Fall back to an adult.
   - Saved bookings stay valid.
   - Groups need one type each.

- [x] Fixtures cover the fallback
- [ ] Checkout asks before it shows a price

${fence}ts
export function fareFor(booking: Booking): Fare {
  const type = booking.passengerType ?? "adult";
  return fares.find((fare) => fare.passengerTypes.includes(type) && fare.validFrom <= booking.departure) ?? standardFare;
}
${fence}

| Passenger | Discount | Needs a document | Applies to |
| --- | ---: | --- | --- |
| Adult | 0% | No | Every fare |
| Child under twelve | 50% | Yes, at the gate | Every fare except night trains |

> A missing type is not an error. It is an old booking.

---

Read [the fare rules](https://example.com/fares?type=adult), <https://example.com/direct>, [the source](/project/src/fares.ts:12) or [this trap](javascript:document.title='owned').

![Fare diagram](https://tracker.example/pixel.png)

[![Build status](https://tracker.example/badge.svg)](https://example.com/build)

<script>document.title = "owned"</script>

<img src="https://tracker.example/html.png" onerror="document.title='owned'">

<iframe src="https://tracker.example/frame"></iframe>

https://example.com/${"averylongaddresswithoutanybreak".repeat(6)}
`;

export const longReplySections = 60;
const longReply = Array.from({ length: longReplySections }, (_, index) => `## Section ${index + 1}\n\nA calm sidebar keeps **section ${index + 1}** easy to find without asking for attention. It stays in one place while the work goes on.\n\n${fence}ts\nshow(${index + 1});\n${fence}\n\n`).join("");

/** Recordings of a real connection in which only the reply is made up. "long" in a message gives the long reply, everything else `reply`. */
export function writeMarkdownRecordings(folder: string, reply = richReply) {
  mkdirSync(folder, { recursive: true });
  cpSync(source, folder, { recursive: true });
  const replace = (from: string, to: string, reply: string, pieceSize: number, pause: number) => {
    const { manifest, frames } = readRecording(readFileSync(join(source, `${from}.jsonl`), "utf8"));
    const isText = ({ message }: Frame) => JSON.stringify(message).includes('"agent_message_chunk"');
    const start = frames.findIndex(isText);
    const template = frames[start]!;
    const pieces = reply.match(new RegExp(`[^]{1,${pieceSize}}`, "g"))!;
    const written = pieces.map((text, index): Frame => {
      const message = structuredClone(template.message) as unknown as { params: { update: { content: { text: string } } } };
      message.params.update.content.text = text;
      return { ...template, at: template.at + index * pause, message: message as unknown as Frame["message"] };
    });
    const rest = frames.slice(start).filter((frame) => !isText(frame)).map((frame) => ({ ...frame, at: frame.at + pieces.length * pause }));
    writeFileSync(join(folder, `${to}.jsonl`), writeRecording({ manifest, frames: [...frames.slice(0, start), ...written, ...rest] }));
  };
  replace("claude-code-read", "claude-code-read", reply, 40, 10);
  replace("claude-code-read", "claude-code-cancel", longReply, 30, 12);
  replace("claude-code-resume-2", "claude-code-resume-2", reply, 40, 10);
  return folder;
}

export function addBackgroundCheck(folder: string, exitCode: number) {
  for (const name of ["read", "resume-2"]) {
    const path = join(folder, `claude-code-${name}.jsonl`);
    const { manifest, frames } = readRecording(readFileSync(path, "utf8"));
    const start = frames.findIndex(frame => JSON.stringify(frame.message).includes('"agent_message_chunk"'));
    const template = frames[start]!;
    const event = (delay: number, update: object): Frame => {
      const message = structuredClone(template.message);
      if (!("params" in message)) throw new Error("Missing session update");
      Object.assign(message.params as object, { update });
      return { ...template, message, at: template.at + delay };
    };
    const terminalId = "sample";
    const delay = 3500;
    const checks = [
      event(0, { sessionUpdate: "terminal_update", terminalId, command: "pnpm test", output: { data: Buffer.from("Running 12 tests").toString("base64") } }),
      event(0, { sessionUpdate: "state_update", state: "idle", stopReason: "end_turn", background: [{ type: "terminal", terminalId }] }),
      event(delay, { sessionUpdate: "terminal_update", terminalId, output: { data: Buffer.from(`12 tests\n[exited with code ${exitCode}]\n`).toString("base64") }, exitStatus: {} }),
      event(delay, { sessionUpdate: "state_update", state: "idle", background: [] }),
      event(delay + 200, { sessionUpdate: "state_update", state: "running", background: [] }),
    ];
    const rest = frames.slice(start).map(frame => ({ ...frame, at: frame.at + delay + 200 }));
    writeFileSync(path, writeRecording({ manifest, frames: [...frames.slice(0, start), ...checks, ...rest] }));
  }
}
