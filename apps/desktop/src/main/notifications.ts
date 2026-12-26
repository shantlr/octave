import { readFileSync } from "node:fs";
import { isPreparing, type NotificationSettings, type WorkspaceEvent } from "@octave/contracts";

export function parseSettings(input: unknown): NotificationSettings {
  if (!input || typeof input !== "object" ||
      !("completed" in input) || typeof input.completed !== "boolean" ||
      !("attention" in input) || typeof input.attention !== "boolean") {
    throw new Error("Invalid notification settings");
  }
  return { completed: input.completed, attention: input.attention };
}

export function readSettings(path: string): NotificationSettings {
  try {
    return parseSettings(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return { completed: false, attention: false };
  }
}

// Only announce transitions out of live work. Later metadata updates can repeat a final status.
export function notificationFor(event: WorkspaceEvent, settings: NotificationSettings, live: ReadonlyMap<string, unknown>) {
  if (event.type === "request.changed" && settings.attention && event.request.status === "pending") {
    return { discussionId: event.request.discussionId, body: "An agent needs your permission." };
  }
  if (event.type === "implementation.changed" && settings.attention) {
    const work = event.implementation;
    if (live.has(work.id) && !isPreparing(work) && work.status !== "started") {
      return { discussionId: work.discussionId, body: "Implementation setup needs your attention." };
    }
  }
  const task = event.type === "run.changed" ? event.run : event.type === "brief.draft-changed" ? event.draft : undefined;
  if (!task || !live.has(task.id)) return;
  const brief = event.type === "brief.draft-changed";
  if (settings.completed && task.status === "completed") {
    return { discussionId: task.discussionId, body: brief ? "Your brief draft is ready." : "An agent finished replying." };
  }
  if (settings.attention && (task.status === "failed" || task.status === "interrupted")) {
    return { discussionId: task.discussionId, body: brief ? "Your brief could not be drafted." : "An agent could not finish replying." };
  }
}
