import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { RunnerSetup } from "../packages/core/src/runners/setup.ts";
import { SshCommands } from "../packages/core/src/runners/ssh.ts";
import { withVps } from "./vps-fixture.ts";

const source = readFileSync(new URL("../packages/core/src/runners/worker.py", import.meta.url), "utf8");
await withVps(async ({ config }) => {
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
    assert.deepEqual(await fresh.checkMachine(), { codex: false, claude: false });
    assert.equal(await fresh.installRequirements([...install.packages]), undefined);
    console.log("Python, Git and Claude sandbox installation, approval scope and reconnect passed.");
  } finally {
    setup.close();
  }
}, "bootstrap");
