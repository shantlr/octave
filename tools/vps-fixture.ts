import { release, temporaryFolder, type Cleanup } from "../tests/support/lifetime.ts";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildPackages } from "@octave/contracts";

export interface Fixture {
  cleanup: Cleanup[];
  config: string;
  directory: string;
  restart(): void;
  /** Runs a shell command in the container as its administrator. */
  admin(command: string): string;
}

function docker(...args: string[]) {
  return execFileSync("docker", args, { encoding: "utf8" }).trim();
}

/** `arch` is the one of this Mac by default. Docker emulates the other one, which takes several times as long. */
export async function withVps(use: (fixture: Fixture) => Promise<void>, mode: boolean | "sandbox" | "bootstrap" | "storage" | "old-node" | "builds" = false, arch?: "x64" | "arm64") {
  const platform = arch ? ["--platform", arch === "x64" ? "linux/amd64" : "linux/arm64"] : [];
  const builds = mode === "builds";
  const auth = mode === true || mode === "sandbox";
  const bootstrap = mode === "bootstrap";
  const storage = mode === "storage";
  docker("info", "--format", "{{.ServerVersion}}");
  const folder = await temporaryFolder("docker");
  const directory = folder.root;
  const label = folder.label!;
  const key = join(directory, "key");
  const config = join(directory, "config");
  let container = "";
  const tag = "octave-test-" + directory.split("/").at(-1)!.toLowerCase();
  const cleanup: Cleanup[] = [];
  const errors: unknown[] = [];
  let built = false;
  try {
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]);
    // Bound the credential lifetime even if the terminal is forcibly closed.
    const lifetime = "timeout -k 5s 30m ";
    execFileSync("docker", ["build", "-q", "--label", label, ...platform, "-t", tag, "-"], { input: `FROM ${auth || builds || bootstrap || storage || mode === "old-node" ? "node:22-bookworm-slim" : "debian:bookworm-slim"}
RUN apt-get update && apt-get install -y --no-install-recommends openssh-server ${bootstrap ? "sudo" : "python3 git"} ca-certificates ${auth || builds ? "bubblewrap socat ripgrep" : ""} ${builds ? Object.values(buildPackages).flat().join(" ") : ""} && mkdir -p /run/sshd && useradd -u 11001 -m -s /bin/bash runner && passwd -d runner && rm /etc/ssh/ssh_host_*
${bootstrap ? `RUN echo 'runner ALL=(root) NOPASSWD: /usr/bin/apt-get update, /usr/bin/dpkg --configure -a, /usr/bin/apt-get install --no-install-recommends --no-remove -y -o DPkg\\:\\:Lock\\:\\:Timeout\\=300 *' > /etc/sudoers.d/runner && chmod 440 /etc/sudoers.d/runner && visudo -c` : ""}
CMD ["sh","-c","ssh-keygen -A && exec ${lifetime}/usr/sbin/sshd -D -e -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no -o PermitRootLogin=no -o StreamLocalBindMask=0111"]
` });
    built = true;
    // Keep CLI state and its own diagnostics off the container's writable layer.
    const privacy = auth ? ["--tmpfs", "/home/runner:exec,nosuid,nodev,uid=11001,gid=11001,mode=0700", "--tmpfs", "/tmp:exec,nosuid,nodev,mode=1777", "--log-driver", "none"] : [];
    // A second disk, two that Octave has to refuse, and a small one that a test can fill.
    if (storage) docker("volume", "create", "--label", label, tag);
    const disks = storage ? ["-v", tag + ":/data", "--tmpfs", "/noexec:noexec,uid=11001,mode=0700", "--tmpfs", "/full:size=64k,uid=11001,mode=0700", "--tmpfs", "/small:size=48m,exec,uid=11001,mode=0700"] : [];
    // What Octave installs for its agents is large, so later checks take it from the first one.
    const runtime = auth || builds ? [] : ["-v", "octave-test-runtime:/runtime"];
    // Docker keeps the sandbox of an agent from starting. Only for a container in which no account is signed in.
    const nested = mode === "sandbox" || builds ? ["seccomp", "apparmor", "systempaths"].flatMap((name) => ["--security-opt", `${name}=unconfined`]) : [];
    container = docker("run", "-d", "--label", label, ...platform, ...nested, ...privacy, ...disks, ...runtime, "-p", "127.0.0.1::22", tag);
    docker("exec", container, "install", "-d", "-o", "runner", "-m", "700", "/home/runner/.ssh");
    execFileSync("docker", ["exec", "-i", "-u", "runner", container, "sh", "-c",
      "umask 077; cat > /home/runner/.ssh/authorized_keys"], { input: readFileSync(key + ".pub") });
    function configure() {
      const port = docker("port", container, "22/tcp").split(":").at(-1);
      const known = join(directory, "hosts");
      docker("exec", container, "sh", "-c", "timeout 15 sh -c 'until test -s /etc/ssh/ssh_host_ed25519_key.pub; do sleep .1; done'");
      writeFileSync(known, "[127.0.0.1]:" + port + " " + docker("exec", container, "cat", "/etc/ssh/ssh_host_ed25519_key.pub") + "\n");
      writeFileSync(config, `Host fixture
    HostName 127.0.0.1
    Port ${port}
    User runner
    IdentityFile "${key}"
    IdentitiesOnly yes
    StrictHostKeyChecking yes
    UserKnownHostsFile "${known}"
`);
    }
    configure();
    await use({ cleanup, directory, config, admin: command => docker("exec", container, "sh", "-c", command), restart() {
      docker("restart", "-t", "1", container);
      configure();
    } });
  } catch (error) {
    errors.push(error);
  }
  await release([() => folder.finish([
    ...cleanup.reverse(),
    () => { if (container) docker("rm", "-f", container); },
    () => { if (built) docker("image", "rm", tag); },
    () => { if (storage) docker("volume", "rm", "-f", tag); },
  ])], errors);
}
