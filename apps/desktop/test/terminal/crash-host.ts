/** Opens a shell in a folder, types a line, prints what it answers and waits to be killed. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Terminals } from "../../src/main/terminal/terminals.ts";

process.stdin.resume().once("end", () => process.exit(1));
const [, , path = "", folder = "", line = ""] = process.argv;
const terminals = new Terminals({
  resolve: () => Promise.resolve({ status: "ready", title: "Crash", repository: { name: "shop", path }, checkout: null }),
  folder,
  shell: { file: "/bin/bash", args: ["--noprofile", "--norc", "-i"] },
});
let text = "";
await terminals.startShell({ discussionId: "one", repositoryId: "one", tabId: "tab", viewId: "view", cols: 200, rows: 24 }, { owner: null, send: (event) => "data" in event && (text += event.data) });
terminals.input("view", line);
const file = join(folder, "terminal-processes.json");
const timer = setInterval(() => {
  // The daemon is not in the file, and only recognized by its mark.
  const pids = [...text.matchAll(/(?:LEFT|SHELL)=(\d+)/g)].map(([, pid]) => pid!);
  if (pids.length < 2 || !existsSync(file) || !pids.every((pid) => readFileSync(file, "utf8").includes(`"pid":${pid}`))) return;
  clearInterval(timer);
  console.log(text, "WRITTEN");
}, 50);
setTimeout(() => process.exit(1), 60_000);
