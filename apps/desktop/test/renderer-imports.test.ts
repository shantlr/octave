import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import { expect, test } from "vitest";
import { rendererConfig } from "../../../tools/build.ts";

/** In the renderer, unless another file is named. */
async function findCycles(input?: string) {
  const cycles: string[] = [];
  await build({
    ...rendererConfig(),
    build: {
      write: false,
      minify: false,
      rolldownOptions: {
        ...(input !== undefined && { input }),
        checks: { circularDependency: true },
        onLog(level, log, forward) {
          if (log.code === "CIRCULAR_DEPENDENCY") cycles.push(log.message);
          else forward(level, log);
        },
      },
    },
  });
  return cycles;
}

test("renderer modules have no circular runtime imports", async () => {
  // An update of the build tool could stop reporting them, and an empty list would say nothing.
  const folder = mkdtempSync(join(tmpdir(), "octave-cycle-"));
  try {
    writeFileSync(join(folder, "one.ts"), `import { two } from "./two.ts";\nexport const one = () => two;\nconsole.log(one());\n`);
    writeFileSync(join(folder, "two.ts"), `import { one } from "./one.ts";\nexport const two = () => one;\n`);
    expect(await findCycles(join(folder, "one.ts"))).toEqual([expect.stringMatching(/one\.ts.*two\.ts/s)]);
  } finally {
    rmSync(folder, { recursive: true });
  }
  expect(await findCycles()).toEqual([]);
});
