#!/usr/bin/env node
// Takes the place of the Claude Code or Codex program below a real adapter. It decides nothing:
// every line goes to the test, which plays the agent. There is no model, tool, network or credential here.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { connect } from "node:net";

const socket = connect(process.env["OCTAVE_STEERING_SOCKET"]!);
socket.write(`${JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), temporary: process.env["TMPDIR"] })}\n`);
process.stdin.pipe(socket);
socket.pipe(process.stdout);
socket.on("error", () => process.exit(1));
socket.on("close", () => process.exit(0));
// A command that a killed agent leaves behind, in a process group of its own.
process.on("SIGUSR2", () => spawn("/bin/sleep", ["97"], { detached: true, stdio: "ignore" }).unref());

// An implementation that leaves a changing process tree behind. It ends with the test, which takes the socket away.
if (existsSync(".sample-running-program")) {
  spawn("/bin/bash", ["-c", 'for i in {1..90}; do [ -S "$OCTAVE_STEERING_SOCKET" ] || exit; sleep 1; done'], { detached: true, stdio: "ignore" }).unref();
}
