/** Opens a shell with a program for each binding, prints their numbers and waits to be killed. */
import { listProcesses } from "../../src/main/terminal/process-tree.ts";
import { Terminals } from "../../src/main/terminal/terminals.ts";
import type { WorktreeBinding } from "../../src/main/terminal/workspace.ts";

const bindings = JSON.parse(process.argv[2]!) as WorktreeBinding[];
const terminals = new Terminals({ resolve: async (id) => ({ status: "ready", binding: bindings[Number(id)]! }), shell: { file: "/bin/bash", args: ["--noprofile", "--norc", "-i"] } });
for (const [index] of bindings.entries()) await terminals.open({ discussionId: String(index), viewId: String(index), restart: false, cols: 80, rows: 24 }, { owner: null, send: () => {} });
const rows = await listProcesses();
console.log(JSON.stringify(rows!.filter(({ parent, name }) => parent === process.pid && name.includes("bash")).map(({ pid }) => pid)));
setInterval(() => {}, 1000);
