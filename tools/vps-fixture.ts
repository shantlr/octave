import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface Fixture {
  config: string;
  directory: string;
  restart(): void;
}

function docker(...args: string[]) {
  return execFileSync("docker", args, { encoding: "utf8" }).trim();
}

export async function withVps(use: (fixture: Fixture) => Promise<void>, mode: boolean | "bootstrap" = false) {
  const auth = mode === true;
  const bootstrap = mode === "bootstrap";
  docker("info", "--format", "{{.ServerVersion}}");
  const directory = mkdtempSync(join(tmpdir(), "octave-vps-"));
  const key = join(directory, "key");
  const config = join(directory, "config");
  let container = "";
  const tag = "octave-test-" + directory.split("/").at(-1)!.toLowerCase();
  let built = false;
  try {
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]);
    // Bound the credential lifetime even if the terminal is forcibly closed.
    const lifetime = auth ? "timeout -k 5s 30m " : "";
    execFileSync("docker", ["build", "-q", "-t", tag, "-"], { input: `FROM ${auth || bootstrap ? "node:22-bookworm-slim" : "debian:bookworm-slim"}
RUN apt-get update && apt-get install -y --no-install-recommends openssh-server ${bootstrap ? "sudo" : "python3 git"} ca-certificates ${auth ? "bubblewrap socat ripgrep" : ""} && mkdir -p /run/sshd && useradd -u 11001 -m -s /bin/bash runner && passwd -d runner && rm /etc/ssh/ssh_host_*
${bootstrap ? "RUN echo 'runner ALL=(root) NOPASSWD: /usr/bin/apt-get update, /usr/bin/apt-get install --no-install-recommends --no-remove -y python3 git, /usr/bin/apt-get install --no-install-recommends --no-remove -y bubblewrap socat ripgrep' > /etc/sudoers.d/runner && chmod 440 /etc/sudoers.d/runner" : ""}
CMD ["sh","-c","ssh-keygen -A && exec ${lifetime}/usr/sbin/sshd -D -e -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no -o PermitRootLogin=no"]
` });
    built = true;
    // Keep CLI state and its own diagnostics off the container's writable layer.
    const privacy = auth ? ["--tmpfs", "/home/runner:exec,nosuid,nodev,uid=11001,gid=11001,mode=0700", "--tmpfs", "/tmp", "--log-driver", "none"] : [];
    container = docker("run", "-d", ...privacy, "-p", "127.0.0.1::22", tag);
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
    await use({ directory, config, restart() {
      docker("restart", "-t", "1", container);
      configure();
    } });
  } finally {
    try {
      try {
        if (container) docker("rm", "-f", container);
      } finally {
        if (built) docker("image", "rm", tag);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
}
