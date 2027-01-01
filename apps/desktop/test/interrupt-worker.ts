import { spawn } from "node:child_process";
import { lifetime, temporaryFolder, stoppedSleep } from "../../../tests/support/lifetime.ts";

const folder = await temporaryFolder();
const owner = await lifetime();
const setup = process.argv[2] === "setup";
const child = spawn(process.execPath, ["-e", `
  process.on("SIGTERM", () => {});
  process.on("SIGHUP", () => {});
  setTimeout(() => process.exit(2), 30000);
  // In the setup case the worker dies before the client can even connect.
  function start() {
    ${owner.node}
    const server = require("net").createServer();
    server.listen(0, "127.0.0.1", () => console.log(server.address().port));
  }
  if (${setup}) process.stdin.resume().once("end", start);
  else start();
`], { cwd: folder.root, detached: true, stdio: ["pipe", "pipe", "ignore"] });

if (setup) {
  process.send!({ root: folder.root, helper: folder.pid, pids: [child.pid], ports: [owner.port] });
} else {
  child.stdout.once("data", (port) => {
    const shell = spawn("/bin/bash", ["-c", stoppedSleep(owner)], { stdio: ["ignore", "pipe", "inherit"] });
    let text = "";
    shell.stdout.on("data", (part) => {
      text += part;
      const match = /PAUSED=(\d+) WATCHER=(\d+)\n/.exec(text);
      if (match) process.send!({ root: folder.root, helper: folder.pid, pids: [child.pid, Number(match[1]), Number(match[2])], ports: [owner.port, Number(port)] });
    });
  });
}
process.once("message", async () => {
  await folder.finish([owner.close]);
  process.exit(0);
});
setTimeout(() => process.exit(2), 30000);
