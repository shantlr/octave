import type { Binding } from "../../ui/resolve.ts";

export type MapCommand = "toggle" | "fit" | "in" | "out";

export function mapBindings(run: (command: MapCommand) => void): Binding[] {
  return [
    { key: "v", run: () => run("toggle") },
    { key: "0", run: () => run("fit") },
    // Shift is part of a plus on many keyboards.
    ...["+", "=", "-"].flatMap((key) => [true, false].map((shift) => ({
      key, shift, repeat: true, run: () => run(key === "-" ? "out" : "in"),
    }))),
  ];
}
