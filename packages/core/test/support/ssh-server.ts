import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";

/** The SSH server of this Mac, as the person who runs the tests, on a port of its own. */
export const sshd = "/usr/sbin/sshd";

export async function freePort() {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, "close");
  return port;
}

export function makeKeys(folder: string, ...others: string[]) {
  for (const name of ["host", "key", ...others]) if (!existsSync(join(folder, name))) execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", join(folder, name)]);
}

/** Needs the keys in `folder`, whose path has no space, because the settings of ssh and its server split there. Its host is `fixture`. */
export async function sshServer(folder: string, name: string, options = "") {
  const port = await freePort();
  const file = join(folder, `${name}-sshd`);
  writeFileSync(file, `Port ${port}\nListenAddress 127.0.0.1\nHostKey ${folder}/host\nAuthorizedKeysFile ${folder}/key.pub\nPidFile none\nStrictModes no\nUsePAM no\n${options}\n`);
  const child = spawn(sshd, ["-D", "-e", "-f", file], { stdio: ["ignore", "ignore", "pipe"] });
  for await (const line of child.stderr!) if (String(line).includes("listening")) break;
  writeFileSync(join(folder, `${name}-hosts`), `[127.0.0.1]:${port} ${readFileSync(join(folder, "host.pub"), "utf8")}`);
  const config = join(folder, `${name}-config`);
  writeFileSync(config, `Host fixture\n  HostName 127.0.0.1\n  Port ${port}\n  User ${userInfo().username}\n  IdentityFile "${folder}/key"\n  IdentitiesOnly yes\n  UserKnownHostsFile "${folder}/${name}-hosts"\n`);
  return { child, config };
}
