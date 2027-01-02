import type { ToolCallUpdate } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { ToolEffect } from "@octave/core";
import type { BackendId } from "./backends.ts";

const readingKinds = ["read", "search", "think", "fetch"];
const editingKinds = ["edit", "delete", "move"];

/** Only read, or write what a test run writes. The words before any option decide. */
const reading = ["ls", "cat", "head", "tail", "wc", "pwd", "grep", "rg", "stat", "file", "diff", "which", "echo", "true", "sleep", "nl", "sort", "uniq", "cut", "tree", "du", "ps", "top", "lsof"];
const local = [
  /^git (status|diff|log|show|branch --show-current|rev-parse|ls-files|blame|add|commit)\b/,
  /^(pnpm|npm|yarn|bun) (run )?(test|lint|typecheck|check|build)(:[\w-]+)?\b/,
  /^((pnpm|yarn|bun) (exec )?|npx )?(vitest|jest|mocha|tsc|eslint|prettier|ruff|mypy|pytest)\b/,
  /^cargo (test|build|check|clippy|fmt)\b/,
  /^go (test|build|vet|fmt)\b/,
  /^(python3? -m )(pytest|unittest|mypy)\b/,
  /^(swift|dotnet) (test|build)\b/,
  /^node --test\b/,
];

/** Anything that could hide another command, or that is not on the lists, counts as unknown. */
export function effectOfCommand(command: string): ToolEffect {
  // Codex names the shell that it runs a command in.
  const inner = /^(?:\/bin\/|\/usr\/bin\/)?(?:zsh|bash|sh) -l?c (['"])([\s\S]*)\1$/.exec(command.trim())?.[2] ?? command.trim();
  // A redirect between the outputs of a command writes no file.
  const text = inner.replace(/\s2>&1\b/g, "");
  if (!text || /[`<>\n]|\$\(/.test(text)) return "unknown";
  const effects = text.split(/&&|\|\|?|;/).map((part): ToolEffect => {
    const words = part.trim();
    if (words.includes("&")) return "unknown";
    if (reading.includes(words.split(/\s/)[0]!.replace(/^\/(?:usr\/)?s?bin\//, ""))) return "none";
    return local.some((pattern) => pattern.test(words)) ? "local" : "unknown";
  });
  return effects.includes("unknown") ? "unknown" : effects.includes("local") ? "local" : "none";
}

/** Whether an earlier step of a command can have changed something before a later one was stopped. To run all of it again would repeat that. */
export function canStopPartway(command: string) {
  const steps = command.split(/&&|\|\||[;\n]/).map((step) => step.trim()).filter(Boolean);
  return steps.slice(0, -1).some((step) => !/^(?:cd|set|export)\s/.test(step) && effectOfCommand(step) === "unknown");
}

/** Judges a tool by what the agent said about it. Its title only counts for Codex, which has nothing but the whole command there. */
export function effectOf({ kind, name, rawInput, title }: ToolCallUpdate, backendId: BackendId): ToolEffect {
  // Octave's own tools only take notes in Octave, and take the same one only once.
  if (name?.startsWith("mcp__octave__") || (backendId === "codex" && (rawInput as { server?: unknown } | null)?.server === "octave")) return "none";
  if (kind && readingKinds.includes(kind)) return "none";
  if (kind && editingKinds.includes(kind)) return "local";
  const command = kind === "execute" && rawInput && typeof rawInput === "object" && "command" in rawInput ? rawInput.command : undefined;
  if (typeof command === "string") return effectOfCommand(command);
  if (backendId === "codex" && kind === "execute" && !rawInput && title) return effectOfCommand(title);
  if (Array.isArray(command) && command.every((word) => typeof word === "string")) return effectOfCommand(command.join(" "));
  return "unknown";
}
