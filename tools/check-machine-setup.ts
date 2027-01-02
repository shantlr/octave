import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { buildPackages, type RunnerPackage } from "../packages/contracts/src/index.ts";
import { RunnerSetup } from "../packages/core/src/runners/setup.ts";
import { SshCommands } from "../packages/core/src/runners/ssh.ts";
import { withVps } from "./vps-fixture.ts";

const source = readFileSync(new URL("../packages/core/src/runners/worker.py", import.meta.url), "utf8");
await withVps(async ({ config, admin }) => {
  const client = new SshCommands("fixture", source, { config });
  const setup = new RunnerSetup();
  const target = { agent: "system", id: "fixture", session: "bootstrap" } as const;
  const install = { ...target, action: "install", packages: ["python3", "git"] } as const;
  try {
    assert.deepEqual((await client.checkMachine()).requirements, { missing: ["python3", "git"], installer: "apt" });
    assert.equal(await client.installRequirements(["git"]), undefined);
    assert.equal(await client.installRequirements([...install.packages], () => false), undefined);
    const reply = await setup.handle({ ...install, packages: [...install.packages] }, client);
    assert.equal(reply.state, "terminal");
    for (let attempt = 0; attempt < 480; attempt++) {
      const result = await setup.handle({ ...target, action: "read" }, client);
      if (result.state === "closed") break;
      await delay(250);
    }
    const fresh = new SshCommands("fixture", source, { config });
    const packages = ["bubblewrap", "socat", "ripgrep"] as const;
    assert.deepEqual((await fresh.checkMachine()).requirements, { missing: packages, installer: "apt", forClaude: true });
    assert.equal(await fresh.installRequirements([...install.packages]), undefined);
    assert.equal(await fresh.installRequirements(["bubblewrap"]), undefined);
    const sandbox = { ...target, session: "sandbox" };
    assert.equal((await setup.handle({ ...sandbox, action: "install", packages: [...packages] }, fresh)).state, "terminal");
    for (let attempt = 0; attempt < 480; attempt++) {
      if ((await setup.handle({ ...sandbox, action: "read" }, fresh)).state === "closed") break;
      await delay(250);
    }
    const ready = await fresh.checkMachine();
    assert.deepEqual(ready, { codex: false, claude: false, builds: { installer: "apt", system: ready.builds!.system, missing: buildPackages } });
    assert.match(ready.builds!.system!, /^Debian GNU\/Linux 12/);
    assert.equal(await fresh.installRequirements([...install.packages]), undefined);

    // The optional packages, each group for itself. Nothing but the chosen ones, also when something else is missing.
    const requested = () => admin("grep -h Commandline /var/log/apt/history.log | tail -1").replace(/.*=300 /, "");
    const build = async (session: string, packages: readonly RunnerPackage[], cancelWhen?: () => boolean) => {
      const own = { ...target, session };
      assert.equal((await setup.handle({ ...own, action: "install", packages: [...packages] }, fresh)).state, "terminal");
      let output = "";
      for (let attempt = 0; attempt < 1200; attempt++) {
        const result = await setup.handle({ ...own, action: "read" }, fresh);
        output += result.output ?? "";
        if (result.state === "closed") return output;
        if (cancelWhen?.()) {
          await setup.handle({ ...own, action: "close" }, fresh);
          return output;
        }
        await delay(100);
      }
      throw new Error(output);
    };
    assert.equal(await fresh.installRequirements(["make"]), undefined);
    await build("native", buildPackages.native);
    assert.equal(requested(), "make g++");
    assert.deepEqual((await fresh.checkMachine()).builds!.missing, { native: [], electron: buildPackages.electron });
    assert.equal(await fresh.installRequirements([...buildPackages.native]), undefined);
    // Cancelled while packages are unpacked. The next attempt waits for what still runs, and completes it.
    const unpacking = () => admin("dpkg-query -W -f '${db:Status-Status}\\n' | sort -u").includes("unpacked");
    await build("cancelled", buildPackages.electron, unpacking);
    const left = (await fresh.checkMachine()).builds!.missing.electron;
    assert.ok(left.length, "It was cancelled too late.");
    const output = await build("again", left);
    assert.deepEqual((await fresh.checkMachine()).builds!.missing, { native: [], electron: [] }, output);
    assert.equal(admin("dpkg --audit"), "");
    console.log(`Optional packages: native builds alone, then the others after a cancellation, which left ${left.join(" ")}.`);
    console.log("Python, Git and Claude sandbox installation, approval scope and reconnect passed.");
  } finally {
    setup.close();
  }
}, "bootstrap");
