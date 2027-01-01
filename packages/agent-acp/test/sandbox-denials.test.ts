import { expect, test } from "vitest";
import { isAbout, parseDenials } from "../src/sandbox-denials.ts";

const record = (eventMessage: string) => JSON.stringify({ eventMessage });

test("only records of the sandbox about files, programs and the network count", () => {
  const output = [
    record("Sandbox: touch(123) deny(1) file-write-create /projects/shop/b\n{\"note\":\"more\"}"),
    record("Sandbox: zsh(124) deny(1) forbidden-exec-sugid"),
    record("Sandbox: Sample Tool(125) deny(1) network-outbound /private/var/run/mDNSResponder"),
    // Programs go on without these.
    record("Sandbox: node(126) deny(1) mach-lookup com.apple.example"),
    record("Sandbox: cat(127) deny(1) file-read-data /dev/disk0"),
    record("A program wrote Sandbox: touch(1) deny(1) file-write-create /a"),
    '{"count":3}', "no json", "",
  ].join("\n");
  expect(parseDenials(output)).toEqual([
    { program: "touch", operation: "file-write-create", target: "/projects/shop/b" },
    { program: "zsh", operation: "forbidden-exec-sugid", target: "" },
    { program: "Sample Tool", operation: "network-outbound", target: "/private/var/run/mDNSResponder" },
  ]);
});

test.each([
  ["the file that the command names", "./save.sh /projects/b.txt", "save-helper", "file-write-create", "/projects/b.txt", true],
  ["the program of the command", "cd src && /usr/bin/touch $FILE", "touch", "file-write-create", "/projects/b.txt", true],
  ["a helper of that program", "git fetch", "git-remote-https", "network-outbound", "/private/var/run/mDNSResponder", true],
  ["a program that the shell could not start", "ps -p 1", "zsh", "forbidden-exec-sugid", "", true],
  ["the history of the shell", "false", "zsh", "file-write-create", "/projects/.history", false],
  ["the network for a package manager", "pnpm install", "node", "network-outbound", "/private/var/run/mDNSResponder", true],
  ["a cache that a script goes on without", "pnpm test", "node", "file-write-create", "/projects/.cache", false],
  ["another program", "pnpm test", "curl", "network-outbound", "*:443", false],
])("a record about %s: %s", (_, command, program, operation, target, isOurs) => {
  expect(isAbout(command, { program, operation, target })).toBe(isOurs);
});
