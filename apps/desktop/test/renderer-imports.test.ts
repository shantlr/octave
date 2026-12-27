import { build } from "vite";
import { expect, test } from "vitest";
import { rendererConfig } from "../../../tools/build.ts";

test("renderer modules have no circular runtime imports", async () => {
  const cycles: string[] = [];
  await build({
    ...rendererConfig(),
    build: {
      write: false,
      minify: false,
      rolldownOptions: {
        checks: { circularDependency: true },
        onLog(level, log, forward) {
          if (log.code === "CIRCULAR_DEPENDENCY") cycles.push(log.message);
          else forward(level, log);
        },
      },
    },
  });
  expect(cycles).toEqual([]);
});
