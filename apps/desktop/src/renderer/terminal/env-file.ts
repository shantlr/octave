import type { TerminalVariable } from "@octave/contracts/terminal";

/** Lines of a `.env` file. Anything else in the text is left out. */
export function parseEnvLines(text: string): TerminalVariable[] {
  return text.split(/\r?\n/).flatMap((line) => {
    const [, name, rest = ""] = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=(.*)$/.exec(line) ?? [];
    if (name === undefined) return [];
    const quoted = /^\s*(["'])(.*?)\1\s*(?:#.*)?$/.exec(rest);
    // Without quotes, a comment can follow.
    return [{ name, value: quoted ? quoted[2]! : rest.replace(/\s+#.*$/, "").trim() }];
  });
}

/** `dev:server` becomes `Dev server`. */
export function titleOf(script: string) {
  const words = script.replaceAll(/[:_-]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
