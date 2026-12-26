import { openCore, type KillJob } from "./fixture.ts";

const { folder, killAt, command } = JSON.parse(process.argv[2] ?? "") as KillJob;
const octave = openCore(folder, (step) => {
  if (step === killAt) process.kill(process.pid, "SIGKILL");
});
console.log("The merge was not interrupted:", await octave.complete(command));
